// src/lib/proposals/inputs.ts
// Data uit de database → invoer voor de (pure) matching: open posten, banklijnen en partijnamen.
// Open posten: enkel die nog open zijn en in euro: voor vreemde munt is nog niet duidelijk
// of totalAmount in euro of in de vreemde munt staat (open vraag in CLAUDE.md).

import { and, eq, isNull, like, or } from "drizzle-orm";
import { db } from "@/db";
import { bookingLines, bookingTransactions, ledgers, openItems, parties } from "@/db/schema";
import { toSignedCents, type BankLine, type MatchItem } from "@/src/lib/matching/candidates";

/** Zo komt euro binnen in `currency.nameNl`. Een lege munt geldt als onbekend en doet niet mee. */
const EURO = "Euro";

export async function loadOpenMatchItems(dossierId: number): Promise<MatchItem[]> {
  const rows = await db
    .select({
      id: openItems.id,
      sourceId: openItems.sourceId,
      identifier: openItems.identifier,
      partyKind: openItems.partyKind,
      partySourceId: openItems.partySourceId,
      documentType: openItems.documentType,
      documentNumber: openItems.documentNumber,
      documentDate: openItems.documentDate,
      ogm: openItems.ogm,
      description: openItems.description,
      direction: openItems.direction,
      amountCents: openItems.amountCents,
    })
    .from(openItems)
    .where(and(
      eq(openItems.dossierId, dossierId),
      isNull(openItems.closedAt),
      eq(openItems.currency, EURO),
    ))
    .orderBy(openItems.id);

  return rows.map(({ direction, amountCents, ...rest }) => ({
    ...rest,
    signedCents: toSignedCents(direction, amountCents),
  }));
}

/**
 * Banklijnen zonder partij op een rekening die begint met een van de prefixen
 * (regel 2: "6", regel 3: "499"). Rekeningen herkennen we aan het nummer, niet aan
 * generalLedgerType (onbetrouwbaar, zie CLAUDE.md).
 */
export async function loadBankLines(dossierId: number, ledgerPrefixes: string[]): Promise<BankLine[]> {
  if (ledgerPrefixes.length === 0) return [];
  const rows = await db
    .select({
      lineKey: bookingLines.lineKey,
      journalCode: bookingTransactions.journalCode,
      documentNumber: bookingTransactions.documentNumber,
      documentDate: bookingTransactions.documentDate,
      ledgerNumber: ledgers.ledgerNumber,
      description: bookingLines.description,
      direction: bookingLines.direction,
      amountCents: bookingLines.amountCents,
    })
    .from(bookingLines)
    .innerJoin(bookingTransactions, eq(bookingTransactions.id, bookingLines.bookingTransactionId))
    .innerJoin(ledgers, and(eq(ledgers.dossierId, bookingLines.dossierId), eq(ledgers.sourceId, bookingLines.ledgerSourceId)))
    .where(and(
      eq(bookingLines.dossierId, dossierId),
      isNull(bookingLines.partyKind),
      or(...ledgerPrefixes.map((p) => like(ledgers.ledgerNumber, `${p}%`))),
    ))
    .orderBy(bookingLines.lineKey);

  return rows.map(({ direction, amountCents, ...rest }) => ({
    ...rest,
    signedCents: toSignedCents(direction, amountCents),
  }));
}

/** Namen van klanten of leveranciers van een dossier: sourceId → naam (enkel voor naamherkenning in code). */
export async function loadPartyNames(dossierId: number, kind: "customer" | "supplier"): Promise<Map<string, string>> {
  const rows = await db
    .select({ sourceId: parties.sourceId, name: parties.name })
    .from(parties)
    .where(and(eq(parties.dossierId, dossierId), eq(parties.kind, kind)));
  return new Map(rows.map((r) => [r.sourceId, r.name]));
}
