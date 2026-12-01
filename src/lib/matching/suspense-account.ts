// src/lib/matching/suspense-account.ts
// Regel 3: wachtrekening. Een banklijn op 499 (zonder partij) is een ontvangst of betaling die de
// inputter nog niet kon toewijzen. Zoek een open factuur of creditnota, van een klant of een
// leverancier, met hetzelfde bedrag en een naam of referentie in de omschrijving.
// Voorstel: de banklijn omboeken naar die partij en afpunten met de factuur.
// Geen match → geen voorstel (geen "vraag aan de klant", zie CLAUDE.md).
// Alle 499-rekeningen: enkel banklijnen komen hier binnen, en technische 499-rekeningen
// (heropening, valutasaldo) komen niet in bankdagboeken.
// De gedeelde logica (kandidaten, score, conflicten, instructie) staat in bank-lines.ts.

import type { BankLine, MatchItem, MatchSettings } from "./candidates";
import { matchBankLines, type BankLineGroup, type BankLineStats } from "./bank-lines";

export type SuspenseAccountStats = BankLineStats;

/** `partyNames`: per soort de sourceId van de partij → naam. */
export function matchSuspenseAccount(
  lines: BankLine[],
  items: MatchItem[],
  partyNames: { customer: Map<string, string>; supplier: Map<string, string> },
  settings: MatchSettings,
): { groups: BankLineGroup[]; candidates: BankLineGroup[]; stats: SuspenseAccountStats } {
  return matchBankLines(
    "suspenseAccount",
    lines.filter((l) => l.ledgerNumber.startsWith("499")),
    items,
    (inv) => partyNames[inv.partyKind].get(inv.partySourceId) ?? null,
    settings,
  );
}
