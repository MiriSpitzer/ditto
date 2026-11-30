// src/lib/sync/booking-transactions.ts
// bookingtransactions van de financiële dagboeken (bank + kas) → bookingTransactions + bookingLines.
// Nodig voor regel 2 (banklijn op klasse 6) en regel 3 (banklijn op wachtrekening 499).
//
// - Per dagboek een eigen cursor (`bookingTransactions:<journalId>`): een nieuw dagboek wordt
//   eerst volledig opgehaald, en een fout in één dagboek raakt de andere niet.
// - Historiek: de laatste HISTORY_MONTHS maanden (FromDate).
// - Lijnen hebben geen id in de API: bij elk opgehaald uittreksel worden de lijnen vervangen.
//   0-lijnen worden niet bewaard; lineNumber = positie in de lijst van Adsolut.
// - Verwijderingen ziet ModifiedSince niet: elke FULL_EVERY_MS een volledige sync per dagboek.
//   Wat dan niet meer terugkomt (verwijderd in Adsolut of buiten de historiek), wordt verwijderd.
// Dagboeken komen uit de tabel `journals`: syncJournals moet in dezelfde run eerst lopen.

import { createHash } from "node:crypto";
import { and, eq, gte, inArray, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { bookingLines, bookingTransactions, journals } from "@/db/schema";
import { getAll } from "@/src/lib/adsolut/client";
import { bookingTransaction, type BookingTransaction } from "@/src/lib/adsolut/schemas";
import { markSynced, syncPlan, type DossierRef } from "./state";
import { chunks, excluded, latestById } from "./util";

/** Historiek voor de matching (CLAUDE.md: 12–18 maanden). */
export const HISTORY_MONTHS = 12;
/** Om de zoveel tijd een volledige sync per dagboek, om verwijderingen in Adsolut op te vangen. */
export const FULL_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** Uittreksels per insert (~10 kolommen) en lijnen per insert (~9 kolommen): ruim onder 65 535 parameters. */
const TX_CHUNK = 500;
const LINE_CHUNK = 2000;

export type BookingSyncResult = {
  journals: number;     // aantal financiële dagboeken
  fullJournals: number; // waarvan volledig gesynct in deze run
  fetched: number;      // opgehaalde uittreksels
  lines: number;        // bewaarde lijnen (zonder 0-lijnen)
  deleted: number;      // verwijderd bij een volledige sync
};

export async function syncBookingTransactions(dossier: DossierRef): Promise<BookingSyncResult> {
  const financial = await db
    .select({ sourceId: journals.sourceId })
    .from(journals)
    .where(and(eq(journals.dossierId, dossier.id), eq(journals.type, "Financial")))
    .orderBy(journals.sourceId);

  const fromDate = historyStart(new Date());
  const total: BookingSyncResult = { journals: financial.length, fullJournals: 0, fetched: 0, lines: 0, deleted: 0 };

  for (const j of financial) {
    const r = await syncJournal(dossier, j.sourceId, fromDate);
    if (r.full) total.fullJournals++;
    total.fetched += r.fetched;
    total.lines += r.lines;
    total.deleted += r.deleted;
  }
  return total;
}

async function syncJournal(dossier: DossierRef, journalSourceId: string, fromDate: Date) {
  const entity = `bookingTransactions:${journalSourceId}` as const;
  const startedAt = new Date();
  const plan = await syncPlan(dossier.id, entity, FULL_EVERY_MS);

  const items = latestById(await getAll(
    `/acc/v1/adm/${dossier.sourceId}/bookingtransactions`,
    bookingTransaction,
    { Journal: journalSourceId, FromDate: fromDate.toISOString().slice(0, 10), ModifiedSince: plan.modifiedSince },
  ));

  // Eén transactie per dagboek: upserts, lijnen vervangen en (bij volledig) verwijderen samen.
  const { lines, deleted } = await db.transaction(async (tx) => {
    let lines = 0;
    for (const chunk of chunks(items, TX_CHUNK)) {
      const saved = await tx
        .insert(bookingTransactions)
        .values(chunk.map((b) => ({
          dossierId: dossier.id,
          sourceId: b.id,
          year: b.accountingPeriod.year,
          journalSourceId: b.journal.id,
          journalCode: b.journal.code,
          documentNumber: b.documentNumber,
          documentDate: b.documentDate,
          sourceLastModified: b.lastModified,
          syncedAt: startedAt,
        })))
        .onConflictDoUpdate({
          target: [bookingTransactions.dossierId, bookingTransactions.sourceId],
          set: {
            year: excluded("year"),
            journalSourceId: excluded("journalSourceId"),
            journalCode: excluded("journalCode"),
            documentNumber: excluded("documentNumber"),
            documentDate: excluded("documentDate"),
            sourceLastModified: excluded("sourceLastModified"),
            syncedAt: excluded("syncedAt"),
          },
        })
        .returning({ id: bookingTransactions.id, sourceId: bookingTransactions.sourceId });

      const idBySource = new Map(saved.map((s) => [s.sourceId, s.id]));
      await tx.delete(bookingLines).where(inArray(bookingLines.bookingTransactionId, saved.map((s) => s.id)));

      const lineRows = chunk.flatMap((b) => lineRowsFor(dossier.id, idBySource.get(b.id)!, b));
      for (const lc of chunks(lineRows, LINE_CHUNK)) await tx.insert(bookingLines).values(lc);
      lines += lineRows.length;
    }

    if (!plan.full) return { lines, deleted: 0 };
    return { lines, deleted: await deleteMissing(tx, dossier.id, journalSourceId, items, fromDate) };
  });

  await markSynced(dossier.id, entity, startedAt, plan.full);
  return { full: plan.full, fetched: items.length, lines, deleted };
}

function lineRowsFor(
  dossierId: number,
  bookingTransactionId: number,
  b: BookingTransaction,
): (typeof bookingLines.$inferInsert)[] {
  const keys = lineKeys(b.id, b.lines);
  return b.lines.flatMap((l, lineNumber) => {
    const lineKey = keys[lineNumber];
    if (lineKey === null) return []; // 0-lijn: negeren
    const party = l.customer ? { kind: "customer" as const, id: l.customer.id }
      : l.supplier ? { kind: "supplier" as const, id: l.supplier.id }
      : null;
    return [{
      dossierId,
      bookingTransactionId,
      lineNumber,
      lineKey,
      ledgerSourceId: l.generalLedger.id,
      direction: l.lineType,
      amountCents: l.amount,
      partyKind: party?.kind ?? null,
      partySourceId: party?.id ?? null,
      description: l.description ?? null,
    }];
  });
}

/**
 * Vaste sleutel per lijn, op inhoud in plaats van positie:
 *   <uittreksel> # <rekening> # <partij of -> # <debit|credit> # <bedrag in cent> # <hash van de omschrijving> # <volgnummer>
 * Het volgnummer (1, 2, …) onderscheidt identieke lijnen binnen hetzelfde uittreksel.
 * De partij zit erin omdat twee klanten hetzelfde bedrag zonder omschrijving kunnen betalen.
 * Een lijn toevoegen of verwijderen verandert de sleutels van de andere lijnen niet.
 * 0-lijnen krijgen `null` (worden niet bewaard) en tellen niet mee voor het volgnummer.
 */
export function lineKeys(
  transactionSourceId: string,
  lines: Pick<BookingTransaction["lines"][number], "generalLedger" | "customer" | "supplier" | "lineType" | "amount" | "description">[],
): (string | null)[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    if (l.amount === 0) return null;
    const party = l.customer ? `c:${l.customer.id}` : l.supplier ? `s:${l.supplier.id}` : "-";
    const base = [transactionSourceId, l.generalLedger.id, party, l.lineType, l.amount, textHash(l.description)].join("#");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}#${n}`;
  });
}

/** Korte hash van de omschrijving; witruimte genormaliseerd, zodat een extra spatie geen nieuwe lijn maakt. */
function textHash(description: string | null | undefined): string {
  const normalized = (description ?? "").trim().replace(/\s+/g, " ");
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Na een volledige sync: alles van dit dagboek dat niet meer terugkwam, verwijderen (lijnen via cascade).
 * Beveiliging: een lege respons terwijl er nog uittreksels binnen de historiek staan, is eerder
 * een fout dan "alles verwijderd". Dan niets verwijderen.
 */
async function deleteMissing(
  tx: Tx,
  dossierId: number,
  journalSourceId: string,
  items: BookingTransaction[],
  fromDate: Date,
): Promise<number> {
  const ofJournal = and(
    eq(bookingTransactions.dossierId, dossierId),
    eq(bookingTransactions.journalSourceId, journalSourceId),
  );

  if (items.length === 0) {
    const inWindow = await tx.$count(bookingTransactions, and(ofJournal, gte(bookingTransactions.documentDate, fromDate)));
    if (inWindow > 0) {
      console.warn(`[sync] dossier ${dossierId}: lege respons voor dagboek ${journalSourceId}, ${inWindow} uittreksels niet verwijderd`);
      return 0;
    }
  }

  const removed = await tx
    .delete(bookingTransactions)
    .where(items.length === 0 ? ofJournal : and(ofJournal, notInArray(bookingTransactions.sourceId, items.map((i) => i.id))))
    .returning({ id: bookingTransactions.id });
  return removed.length;
}

/** Eerste dag van de historiek: vandaag min HISTORY_MONTHS maanden, middernacht UTC. */
function historyStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCMonth(d.getUTCMonth() - HISTORY_MONTHS);
  return d;
}
