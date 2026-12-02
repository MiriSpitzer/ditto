// src/lib/proposals/index.ts
// Per dossier in twee stappen, aangeroepen vanuit jobs/nightly.ts (na een geslaagde sync):
//   1. matchDossier: instellingen en data lezen → regels 1, 2 en 3 → triage → conflicten tussen regels
//      oplossen → twijfelgevallen en de vragen voor Claude opbouwen. Niets wordt opgeslagen.
//   2. saveDossier: de antwoorden van Claude controleren en toepassen (matching/validate.ts), dan de
//      voorstellen opslaan (in één keer).
// Daartussen legt de job de twijfelgevallen van alle dossiers om beurten aan Claude voor (llm/client.ts).

import type { CaseOutcome, CaseRequest } from "@/src/lib/llm/client";
import { buildCaseInput } from "@/src/lib/llm/resolve-match";
import type { MatchSettings } from "@/src/lib/matching/candidates";
import { resolveAcrossRules, type ConflictStats } from "@/src/lib/matching/conflicts";
import { buildDoubtCases, type AnyGroup } from "@/src/lib/matching/doubt-cases";
import { applyClaudeAnswers, type ValidationStats } from "@/src/lib/matching/validate";
import type { TriageKind } from "@/src/lib/matching/triage";
import { matchOpenPayments, type OpenPaymentsStats } from "@/src/lib/matching/open-payments";
import { matchPaymentsInCosts, type PaymentInCostsStats } from "@/src/lib/matching/payment-in-costs";
import { matchSuspenseAccount, type SuspenseAccountStats } from "@/src/lib/matching/suspense-account";
import { triageAll } from "@/src/lib/matching/triage";
import { loadMatchSettings } from "@/src/lib/settings";
import { loadBankLines, loadOpenMatchItems, loadPartyNames } from "./inputs";
import { rejectedFingerprints } from "@/src/lib/dashboard/feedback";
import { groupFingerprint, saveProposals, type SaveResult } from "./save";

type MatchStats = {
  openPayments: OpenPaymentsStats;
  paymentInCosts: PaymentInCostsStats;
  suspenseAccount: SuspenseAccountStats;
  conflicts: ConflictStats;
  rejectedByFeedback: number; // groepen weggelaten omdat de laatste feedback ✗ is
};

/** Resultaat van stap 1: nog niet opgeslagen. */
export type DossierMatch = {
  dossierId: number;
  settings: MatchSettings;
  openItems: number;
  stats: MatchStats;
  groups: (AnyGroup & { kind: TriageKind })[]; // na triage en conflicten
  requests: CaseRequest[];     // twijfelgevallen met de vraag voor Claude
};

export type MatchReport = SaveResult & {
  openItems: number; // aantal open posten in euro dat de matching kreeg
  stats: MatchStats;
  /** Aantal opgeslagen groepen (voorstel + twijfel) per regel, na het oplossen van conflicten. */
  perRule: { openPayments: number; paymentInCosts: number; suspenseAccount: number };
  /** Twijfelgevallen: aantal, kandidaten per geval, en wat de Claude-stap ermee deed. */
  doubtCases: {
    cases: number;
    byCandidateCount: Record<string, number>;
    claude: {
      answered: number;  // waarvan fromCache uit de cache
      fromCache: number;
      chosen: number;    // Claude koos een kandidaat (choice ≠ null)
      high: number;      // waarvan met confidence "high"
      failed: number;
      skipped: number;
    };
    /** Controle en toepassing van de antwoorden (validate.ts). */
    validation: ValidationStats;
  };
};

export async function matchDossier(dossierId: number): Promise<DossierMatch> {
  const settings = await loadMatchSettings(dossierId);
  const items = await loadOpenMatchItems(dossierId);
  const names = {
    customer: await loadPartyNames(dossierId, "customer"),
    supplier: await loadPartyNames(dossierId, "supplier"),
  };

  const rule1 = matchOpenPayments(items, settings);
  const rule2 = matchPaymentsInCosts(await loadBankLines(dossierId, ["6"]), items, names.supplier, settings);
  const rule3 = matchSuspenseAccount(await loadBankLines(dossierId, ["499"]), items, names, settings);

  // Negeerlijst: voorstellen met ✗ als laatste feedback komen niet terug. Weglaten vóór de conflicten,
  // zodat hun posten vrij worden voor andere combinaties, en ook als alternatief voor Claude.
  const rejected = await rejectedFingerprints(dossierId);
  const notRejected = (g: AnyGroup) => !rejected.has(groupFingerprint(dossierId, g));

  const triaged = [
    ...triageAll(rule1.groups, settings),
    ...triageAll(rule2.groups, settings),
    ...triageAll(rule3.groups, settings),
  ];
  const kept = triaged.filter(notRejected);
  const resolved = resolveAcrossRules(kept);
  const candidates = [...rule1.candidates, ...rule2.candidates, ...rule3.candidates].filter(notRejected);
  const cases = buildDoubtCases(resolved.groups, candidates);
  const partyName = (kind: "customer" | "supplier", sourceId: string) => names[kind].get(sourceId) ?? null;

  return {
    dossierId,
    settings,
    openItems: items.length,
    stats: {
      openPayments: rule1.stats,
      paymentInCosts: rule2.stats,
      suspenseAccount: rule3.stats,
      conflicts: resolved.stats,
      rejectedByFeedback: triaged.length - kept.length,
    },
    groups: resolved.groups,
    requests: cases.map((c) => ({ dossierId, case: c, input: buildCaseInput(c, partyName) })),
  };
}

/** `outcomes`: per twijfelgeval (zelfde volgorde als m.requests) wat de Claude-stap opleverde. */
export async function saveDossier(m: DossierMatch, runId: number, outcomes: CaseOutcome[]): Promise<MatchReport> {
  const decisions = outcomes.map((o) =>
    o.status === "answered" ? { choice: o.answer.choice, confidence: o.answer.confidence, llmCallId: o.llmCallId } : null,
  );
  const applied = applyClaudeAnswers(m.groups, m.requests.map((r) => r.case), decisions, m.settings);
  const saved = await saveProposals(m.dossierId, runId, applied.groups);

  const byCandidateCount: Record<string, number> = {};
  for (const r of m.requests) {
    const n = r.case.candidates.length;
    byCandidateCount[n] = (byCandidateCount[n] ?? 0) + 1;
  }
  const answers = outcomes.flatMap((o) => (o.status === "answered" ? [o] : []));

  const count = (rule: string) => applied.groups.filter((g) => g.rule === rule).length;
  return {
    ...saved,
    openItems: m.openItems,
    stats: m.stats,
    perRule: {
      openPayments: count("openPayments"),
      paymentInCosts: count("paymentInCosts"),
      suspenseAccount: count("suspenseAccount"),
    },
    doubtCases: {
      cases: m.requests.length,
      byCandidateCount,
      claude: {
        answered: answers.length,
        fromCache: answers.filter((a) => a.cached).length,
        chosen: answers.filter((a) => a.answer.choice !== null).length,
        high: answers.filter((a) => a.answer.choice !== null && a.answer.confidence === "high").length,
        failed: outcomes.filter((o) => o.status === "failed").length,
        skipped: outcomes.filter((o) => o.status === "skipped").length,
      },
      validation: applied.stats,
    },
  };
}
