// src/lib/sync/open-items.ts
// opentransactions → openItems. Volledige snapshot per run (geen ModifiedSince mogelijk):
// wat terugkomt wordt geüpsert, wat verdwijnt krijgt `closedAt` (= afgepunt of verwijderd in Adsolut).
// Upsert en sluiten in één transactie: het dashboard ziet nooit een halve toestand.

import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { openItems } from "@/db/schema";
import { get, getAll } from "@/src/lib/adsolut/client";
import {
  openTransactionParty,
  openTransactionPeriods,
  type AccountingPeriod,
} from "@/src/lib/adsolut/schemas";
import type { DossierRef } from "./state";

/** ~20 kolommen per rij: ruim onder de Postgres-limiet van 65 535 parameters per query. */
const CHUNK = 1000;

type OpenItemRow = typeof openItems.$inferInsert;

export type OpenItemSyncResult = {
  period: string; // "jaar/nummer" van de gebruikte snapshotperiode
  fetched: number;
  created: number;
  reopened: number;
  closed: number;
  /** Lege snapshot terwijl de database nog open posten heeft: niets gesloten (zie waarschuwing). */
  closeSkipped: boolean;
};

export async function syncOpenItems(dossier: DossierRef): Promise<OpenItemSyncResult> {
  const startedAt = new Date();
  const base = `/acc/v1/adm/${dossier.sourceId}/opentransactions`;

  const period = snapshotPeriod(await get(`${base}/accountingperiods`, openTransactionPeriods), startedAt);
  const parties = await getAll(`${base}/page`, openTransactionParty, { Period: period.id, Scope: "All" });

  // Eén rij per post; bij een dubbel id (pagina's verschoven tijdens het ophalen) wint de laatste.
  const rows = new Map<string, OpenItemRow>();
  for (const p of parties) {
    // Het schema garandeert precies één van customer/supplier.
    const partyKind = p.customer ? "customer" : "supplier";
    const partySourceId = (p.customer ?? p.supplier)!.id;
    for (const t of p.openTransactions) {
      rows.set(t.id, {
        dossierId: dossier.id,
        sourceId: t.id,
        identifier: t.identifier,
        partyKind,
        partySourceId,
        journalSourceId: t.journal.id,
        journalCode: t.journal.code,
        documentType: t.documentType,
        documentNumber: t.documentNumber,
        documentDate: t.documentDate,
        dueDate: t.dueDate,
        ogm: t.ogm ?? null,
        description: t.description ?? null,
        direction: t.movementType,
        amountCents: t.totalAmount,
        currency: t.currency?.nameNl ?? null,
        invoiceStateCode: t.invoiceState?.code ?? null,
        matchReference: t.matchReference ?? null,
        lastSeenAt: startedAt,
        closedAt: null,
        syncedAt: startedAt,
      });
    }
  }
  const items = [...rows.values()];

  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ sourceId: openItems.sourceId, closedAt: openItems.closedAt })
      .from(openItems)
      .where(eq(openItems.dossierId, dossier.id));
    const before = new Map(existing.map((e) => [e.sourceId, e.closedAt]));
    const openBefore = existing.filter((e) => e.closedAt === null).length;

    for (let i = 0; i < items.length; i += CHUNK) {
      await tx
        .insert(openItems)
        .values(items.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: [openItems.dossierId, openItems.sourceId],
          // firstSeenAt bewust niet: dat blijft het moment van de eerste keer.
          set: {
            identifier: excluded("identifier"),
            partyKind: excluded("partyKind"),
            partySourceId: excluded("partySourceId"),
            journalSourceId: excluded("journalSourceId"),
            journalCode: excluded("journalCode"),
            documentType: excluded("documentType"),
            documentNumber: excluded("documentNumber"),
            documentDate: excluded("documentDate"),
            dueDate: excluded("dueDate"),
            ogm: excluded("ogm"),
            description: excluded("description"),
            direction: excluded("direction"),
            amountCents: excluded("amountCents"),
            currency: excluded("currency"),
            invoiceStateCode: excluded("invoiceStateCode"),
            matchReference: excluded("matchReference"),
            lastSeenAt: excluded("lastSeenAt"),
            closedAt: sql`null`,
            syncedAt: excluded("syncedAt"),
          },
        });
    }

    // Beveiliging: een lege snapshot terwijl er nog open posten zijn, is eerder een fout dan
    // "alles afgepunt". Dan niets sluiten, anders volgen valse "afgepunt"-signalen.
    const closeSkipped = items.length === 0 && openBefore > 0;
    let closed = 0;
    if (closeSkipped) {
      console.warn(`[sync] dossier ${dossier.id}: lege open-postensnapshot, ${openBefore} posten niet gesloten`);
    } else {
      const res = await tx
        .update(openItems)
        .set({ closedAt: startedAt })
        .where(and(
          eq(openItems.dossierId, dossier.id),
          isNull(openItems.closedAt),
          lt(openItems.lastSeenAt, startedAt),
        ))
        .returning({ id: openItems.id });
      closed = res.length;
    }

    return {
      period: `${period.year}/${period.number}`,
      fetched: items.length,
      created: items.filter((r) => !before.has(r.sourceId)).length,
      reopened: items.filter((r) => before.has(r.sourceId) && before.get(r.sourceId) !== null).length,
      closed,
      closeSkipped,
    };
  });
}

/** Reguliere periode (1–97) waarin `today` valt; anders de laatste reguliere. 98/99 = jaarafsluiting. */
function snapshotPeriod(periods: AccountingPeriod[], today: Date): AccountingPeriod {
  const regular = periods.filter((p) => p.number >= 1 && p.number <= 97);
  const current = regular.find((p) => p.startDate <= today && today <= endOfDay(p.endDate));
  if (current) return current;
  const last = regular.sort((a, b) => a.endDate.getTime() - b.endDate.getTime()).at(-1);
  if (!last) throw new Error("Geen reguliere periode gevonden voor de open posten");
  return last;
}

/** endDate komt binnen als middernacht UTC: de hele dag hoort nog bij de periode. */
function endOfDay(d: Date): Date {
  return new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1);
}

function excluded(column: string) {
  return sql.raw(`excluded."${column}"`);
}
