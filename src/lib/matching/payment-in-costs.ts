// src/lib/matching/payment-in-costs.ts
// Regel 2: betaling rechtstreeks in de kosten. Een banklijn op klasse 6 (zonder partij) terwijl er
// een open aankoopfactuur is met hetzelfde bedrag, bij een leverancier wiens naam in de omschrijving staat.
// Voorstel: de banklijn omboeken naar die leverancier en afpunten met de factuur.
// Ook terugbetalingen: een creditlijn op klasse 6 tegenover een open creditnota van een leverancier.
// De gedeelde logica (kandidaten, score, conflicten, instructie) staat in bank-lines.ts.

import type { BankLine, MatchItem, MatchSettings } from "./candidates";
import { matchBankLines, type BankLineGroup, type BankLineStats } from "./bank-lines";

export type PaymentInCostsStats = BankLineStats;

/** `supplierNames`: sourceId van de leverancier → naam. */
export function matchPaymentsInCosts(
  lines: BankLine[],
  items: MatchItem[],
  supplierNames: Map<string, string>,
  settings: MatchSettings,
): { groups: BankLineGroup[]; candidates: BankLineGroup[]; stats: PaymentInCostsStats } {
  return matchBankLines(
    "paymentInCosts",
    lines.filter((l) => l.ledgerNumber.startsWith("6")),
    items.filter((i) => i.partyKind === "supplier"),
    (inv) => supplierNames.get(inv.partySourceId) ?? null,
    settings,
  );
}
