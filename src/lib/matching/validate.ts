// src/lib/matching/validate.ts
// Claude-stap, deel 4: de antwoorden van Claude controleren en toepassen op de groepen van een dossier.
//
// Per twijfelgeval (kandidaat A = de twijfelgroep):
//   - geen antwoord (mislukt of overgeslagen)  → A blijft twijfel
//   - geen kandidaat (choice null)              → A wordt "rejected": bewaard, niet getoond
//   - kandidaat A met medium/low                → A blijft twijfel (met llmCallId: Claude's suggestie)
//   - kandidaat X ≠ A met medium/low            → X wordt de getoonde twijfel in plaats van A (posten en
//     reden horen zo bij elkaar), tenzij X een post deelt met een andere groep die bewaard wordt: dan
//     blijft A, zonder suggestie (llmCallId null)
//   - kandidaat X met high + geslaagde controle → X wordt een voorstel "via Claude"
// Controle bij high (harde regel: Claude rekent niet, de code controleert):
//   1. het label bestaat in het geval
//   2. het verschil ligt binnen maxDifferenceCents, of het is een deelbetaling met bewijs
//   3. X raakt geen post of banklijn van een voorstel van de code
//   4. X botst niet met een andere keuze van Claude (dezelfde groep twee keer is geen botsing)
// Een twijfelgroep die een post deelt met een nieuw voorstel via Claude valt weg (één post, één voorstel).
// Pure functie, vaste volgorde: zelfde input = zelfde resultaat.

import type { MatchSettings } from "./candidates";
import { groupKey, groupResources, type AnyGroup, type CaseLabel, type DoubtCase } from "./doubt-cases";
import type { TriageKind } from "./triage";

export type FinalKind = TriageKind | "rejected";

export type FinalGroup = AnyGroup & {
  kind: FinalKind;
  decidedBy: "code" | "claude";
  llmCallId: number | null;
};

/** Wat Claude over een geval zei; null = geen antwoord (mislukt of overgeslagen). */
export type ClaudeDecision = {
  choice: CaseLabel | null;
  confidence: "high" | "medium" | "low";
  llmCallId: number;
} | null;

export type InvalidReason = "unknownLabel" | "difference" | "clashesWithProposal" | "clashesWithOtherChoice";

export type ValidationStats = {
  promoted: number;  // nieuwe voorstellen via Claude
  rejected: number;  // twijfel die Claude afwees
  invalid: Partial<Record<InvalidReason, number>>; // high-keuzes die de controle niet haalden
  dropped: number;   // twijfelgroepen die wegvielen door een voorstel via Claude
  swapped: number;   // twijfel vervangen door het alternatief dat Claude (medium/low) koos
  swapBlocked: number; // alternatief botste: A blijft, zonder suggestie
};

export function applyClaudeAnswers(
  groups: (AnyGroup & { kind: TriageKind })[],
  cases: DoubtCase[],
  decisions: ClaudeDecision[],
  settings: Pick<MatchSettings, "maxDifferenceCents">,
): { groups: FinalGroup[]; stats: ValidationStats } {
  const stats: ValidationStats = { promoted: 0, rejected: 0, invalid: {}, dropped: 0, swapped: 0, swapBlocked: 0 };
  const invalid = (reason: InvalidReason) => (stats.invalid[reason] = (stats.invalid[reason] ?? 0) + 1);

  const taken = new Set(groups.filter((g) => g.kind === "proposal").flatMap(groupResources));

  // Per twijfelgroep (sleutel van A): wat er met A gebeurt als hij niet wegvalt.
  const doubtOutcome = new Map<string, { kind: FinalKind; llmCallId: number | null }>();
  // Geldige high-keuzes, in de volgorde van de gevallen.
  const picks: { key: string; group: AnyGroup; llmCallId: number }[] = [];
  // medium/low op een ander alternatief dan A: sleutel van A → gekozen alternatief.
  const swaps = new Map<string, { group: AnyGroup; llmCallId: number }>();

  cases.forEach((c, i) => {
    const d = decisions[i];
    const aKey = groupKey(c.candidates[0].group);
    if (!d) return; // geen antwoord: A blijft twijfel zonder llmCallId
    if (d.choice === null) {
      doubtOutcome.set(aKey, { kind: "rejected", llmCallId: d.llmCallId });
      return;
    }
    doubtOutcome.set(aKey, { kind: "doubt", llmCallId: d.llmCallId });
    const chosen = c.candidates.find((x) => x.label === d.choice);
    if (d.confidence !== "high") {
      if (chosen && groupKey(chosen.group) !== aKey) swaps.set(aKey, { group: chosen.group, llmCallId: d.llmCallId });
      return;
    }

    if (!chosen) return invalid("unknownLabel");
    const g = chosen.group;
    const partial = g.score.details.some((x) => x.criterion === "partialPayment");
    if (!partial && Math.abs(g.score.differenceCents) > settings.maxDifferenceCents) return invalid("difference");
    if (groupResources(g).some((r) => taken.has(r))) return invalid("clashesWithProposal");
    picks.push({ key: groupKey(g), group: g, llmCallId: d.llmCallId });
  });

  // Keuzes die een post delen met een andere (verschillende) keuze: geen van beide wordt een voorstel.
  const unique = new Map<string, (typeof picks)[number]>();
  for (const p of picks) if (!unique.has(p.key)) unique.set(p.key, p);
  const owners = new Map<string, Set<string>>(); // bron → sleutels van keuzes die hem gebruiken
  for (const p of unique.values()) {
    for (const r of groupResources(p.group)) {
      if (!owners.has(r)) owners.set(r, new Set());
      owners.get(r)!.add(p.key);
    }
  }
  const clashing = new Set([...owners.values()].filter((s) => s.size > 1).flatMap((s) => [...s]));
  for (const p of picks) if (clashing.has(p.key)) invalid("clashesWithOtherChoice");
  const promoted = [...unique.values()].filter((p) => !clashing.has(p.key));
  const promotedKeys = new Set(promoted.map((p) => p.key));
  const promotedResources = new Set(promoted.flatMap((p) => groupResources(p.group)));

  const out: FinalGroup[] = [];
  const emitted = new Set<string>();
  const emitPromoted = (p: (typeof promoted)[number]) => {
    out.push({ ...p.group, kind: "proposal", decidedBy: "claude", llmCallId: p.llmCallId });
    emitted.add(p.key);
    stats.promoted++;
  };

  for (const g of groups) {
    const key = groupKey(g);
    if (g.kind === "proposal") {
      out.push({ ...g, decidedBy: "code", llmCallId: null });
      continue;
    }
    if (promotedKeys.has(key)) {
      emitPromoted(promoted.find((p) => p.key === key)!);
      continue;
    }
    if (groupResources(g).some((r) => promotedResources.has(r))) {
      stats.dropped++;
      continue;
    }
    const o = doubtOutcome.get(key) ?? { kind: "doubt" as const, llmCallId: null };
    if (o.kind === "rejected") stats.rejected++;
    out.push({ ...g, kind: o.kind, decidedBy: "code", llmCallId: o.llmCallId });
  }
  // Keuzes die geen twijfelgroep waren (een alternatief B–E): achteraan, in de volgorde van de gevallen.
  for (const p of promoted) if (!emitted.has(p.key)) emitPromoted(p);

  // Twijfel vervangen door Claude's alternatief (medium/low), in de volgorde van de gevallen. Enkel als
  // het alternatief geen post deelt met een andere groep die bewaard wordt (ook niet met een eerdere wissel).
  for (const [aKey, s] of swaps) {
    const idx = out.findIndex((g) => g.kind === "doubt" && groupKey(g) === aKey);
    if (idx < 0) continue; // A viel weg door een voorstel via Claude
    const occupied = new Set(out.filter((_, i) => i !== idx).flatMap(groupResources));
    if (groupResources(s.group).some((r) => occupied.has(r))) {
      out[idx] = { ...out[idx], llmCallId: null };
      stats.swapBlocked++;
      continue;
    }
    out[idx] = { ...s.group, kind: "doubt", decidedBy: "code", llmCallId: s.llmCallId };
    stats.swapped++;
  }

  return { groups: out, stats };
}
