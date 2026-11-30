// src/lib/proposals/index.ts
// Eén dossier: instellingen en data lezen → regels 1, 2 en 3 → triage → opslaan (in één keer).
// Wordt per dossier aangeroepen vanuit jobs/nightly.ts, na een geslaagde sync van dat dossier.
// TODO: conflicten tussen regels (dezelfde factuur in meerdere regels) oplossen vóór de Claude-stap.
// Tot dan kunnen zulke voorstellen naast elkaar bestaan.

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
  };
  /** Aantal opgeslagen groepen (voorstel + twijfel) per regel. */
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

  const kept1 = triageAll(rule1.groups, settings);
  const kept2 = triageAll(rule2.groups, settings);
  const kept3 = triageAll(rule3.groups, settings);
  const saved = await saveProposals(dossierId, runId, [...kept1, ...kept2, ...kept3]);

  return {
    ...saved,
    openItems: items.length,
    stats: { openPayments: rule1.stats, paymentInCosts: rule2.stats, suspenseAccount: rule3.stats },
    perRule: { openPayments: kept1.length, paymentInCosts: kept2.length, suspenseAccount: kept3.length },
  };
}
