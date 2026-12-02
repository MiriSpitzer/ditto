// src/lib/matching/labels.ts
// Namen voor de boekhouder: één plaats, overal hergebruikt (dashboard, later de mail).
// Nooit "regel 1/2/3" of interne namen tonen (zie CLAUDE.md, "Taal in de reden").

import type { AnyGroup } from "./doubt-cases";

export type RuleId = AnyGroup["rule"];

export const RULE_LABELS: Record<RuleId, string> = {
  openPayments: "Betaling ↔ openstaande factuur",
  paymentInCosts: "Betaling op kosten geboekt ↔ openstaande aankoopfactuur",
  suspenseAccount: "Betaling op wachtrekening ↔ openstaande factuur",
};

/** Kleine aanduidingen naast het label, in deze volgorde. */
export type Badge = "twijfel" | "deelbetaling" | "via Claude" | "suggestie Claude";
export const BADGE_ORDER: Badge[] = ["twijfel", "deelbetaling", "via Claude", "suggestie Claude"];
