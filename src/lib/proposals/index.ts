// src/lib/proposals/index.ts
// Eén dossier: instellingen + open posten lezen → regel 1 → triage → opslaan.
// Wordt per dossier aangeroepen vanuit jobs/nightly.ts, na een geslaagde sync van dat dossier.

import { matchOpenPayments, type OpenPaymentsStats } from "@/src/lib/matching/open-payments";
import { triageAll } from "@/src/lib/matching/triage";
import { loadMatchSettings } from "@/src/lib/settings";
import { loadOpenMatchItems } from "./inputs";
import { saveProposals, type SaveResult } from "./save";

export type MatchReport = SaveResult & {
  openItems: number; // aantal open posten in euro dat de matching kreeg
  stats: OpenPaymentsStats;
};

export async function matchAndSave(dossierId: number, runId: number): Promise<MatchReport> {
  const settings = await loadMatchSettings(dossierId);
  const items = await loadOpenMatchItems(dossierId);
  const { groups, stats } = matchOpenPayments(items, settings);
  const saved = await saveProposals(dossierId, runId, triageAll(groups, settings));
  return { ...saved, openItems: items.length, stats };
}
