// src/lib/proposals/index.ts
// Eén dossier: instellingen en data lezen → regels 1, 2 en 3 → triage → conflicten tussen regels
// oplossen → opslaan (in één keer).
// Wordt per dossier aangeroepen vanuit jobs/nightly.ts, na een geslaagde sync van dat dossier.

import { resolveAcrossRules, type ConflictStats } from "@/src/lib/matching/conflicts";
import { matchOpenPayments, type OpenPaymentsStats } from "@/src/lib/matching/open-payments";
import { matchPaymentsInCosts, type PaymentInCostsStats } from "@/src/lib/matching/payment-in-costs";
import { matchSuspenseAccount, type SuspenseAccountStats } from "@/src/lib/matching/suspense-account";
import { triageAll } from "@/src/lib/matching/triage";
import { loadMatchSettings } from "@/src/lib/settings";
import { loadBankLines, loadOpenMatchItems, loadPartyNames } from "./inputs";
import { saveProposals, type SaveResult } from "./save";

export type MatchReport = SaveResult & {
  openItems: number; // aantal open posten in euro dat de matching kreeg
  stats: {
    openPayments: OpenPaymentsStats;
    paymentInCosts: PaymentInCostsStats;
    suspenseAccount: SuspenseAccountStats;
    conflicts: ConflictStats;
  };
  /** Aantal opgeslagen groepen (voorstel + twijfel) per regel, na het oplossen van conflicten. */
  perRule: { openPayments: number; paymentInCosts: number; suspenseAccount: number };
};

export async function matchAndSave(dossierId: number, runId: number): Promise<MatchReport> {
  const settings = await loadMatchSettings(dossierId);
  const items = await loadOpenMatchItems(dossierId);
  const names = {
    customer: await loadPartyNames(dossierId, "customer"),
    supplier: await loadPartyNames(dossierId, "supplier"),
  };

  const rule1 = matchOpenPayments(items, settings);
  const rule2 = matchPaymentsInCosts(await loadBankLines(dossierId, ["6"]), items, names.supplier, settings);
  const rule3 = matchSuspenseAccount(await loadBankLines(dossierId, ["499"]), items, names, settings);

  const triaged = [
    ...triageAll(rule1.groups, settings),
    ...triageAll(rule2.groups, settings),
    ...triageAll(rule3.groups, settings),
  ];
  const resolved = resolveAcrossRules(triaged);
  const saved = await saveProposals(dossierId, runId, resolved.groups);

  const count = (rule: string) => resolved.groups.filter((g) => g.rule === rule).length;
  return {
    ...saved,
    openItems: items.length,
    stats: {
      openPayments: rule1.stats,
      paymentInCosts: rule2.stats,
      suspenseAccount: rule3.stats,
      conflicts: resolved.stats,
    },
    perRule: {
      openPayments: count("openPayments"),
      paymentInCosts: count("paymentInCosts"),
      suspenseAccount: count("suspenseAccount"),
    },
  };
}
