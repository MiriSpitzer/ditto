// src/lib/matching/doubt-cases.ts
// Twijfelgevallen voor de Claude-stap. Per groep die na triage en conflicten twijfel is: één geval
// met die groep als kandidaat A, plus de andere groepen (uit eender welke regel) die er een open post
// of banklijn mee delen. Claude kiest daarna één kandidaat of geen (zie llm/).
//
// - Kandidaten die botsen met een voorstel van de code vallen weg: Claude kan geen zeker voorstel
//   ongedaan maken.
// - Hoogstens MAX_CASE_CANDIDATES kandidaten: A, dan de rest op score (hoog → laag), vaste volgorde.
// Pure functie.

import type { BankLineGroup } from "./bank-lines";
import type { BankLine, MatchItem } from "./candidates";
import type { MatchGroup } from "./open-payments";
import type { TriageKind } from "./triage";

export const MAX_CASE_CANDIDATES = 5;
export const CASE_LABELS = ["A", "B", "C", "D", "E"] as const;
export type CaseLabel = (typeof CASE_LABELS)[number];

export type AnyGroup = MatchGroup | BankLineGroup;

export type DoubtCase = {
  rule: AnyGroup["rule"];
  /** Sleutel van het anker (zie caseAnchor): "line:<lineKey>", of de sourceId van de betaling of factuur. */
  caseKey: string;
  candidates: { label: CaseLabel; group: AnyGroup }[]; // candidates[0] = de twijfelgroep zelf
};

/** Bronnen van een groep: open posten ("o:<id>") en banklijnen ("l:<lineKey>"). */
export function groupResources(g: AnyGroup): string[] {
  const items = "bankLine" in g ? g.invoices : [...g.payments, ...g.invoices];
  const res = items.map((i) => `o:${i.id}`);
  if ("bankLine" in g) res.push(`l:${g.bankLine.lineKey}`);
  return res;
}

/** Vaste sleutel van een groep binnen een run: dezelfde bronnen = dezelfde groep. */
export function groupKey(g: AnyGroup): string {
  return `${g.rule}|${[...groupResources(g)].sort().join(",")}`;
}

/** Het anker van een geval: de banklijn, de enige betaling, of anders de eerste factuur van groep A. */
export function caseAnchor(
  g: AnyGroup,
): { line: BankLine } | { item: MatchItem; role: "payment" | "invoice" } {
  if ("bankLine" in g) return { line: g.bankLine };
  if (g.payments.length === 1) return { item: g.payments[0], role: "payment" };
  return { item: g.invoices[0], role: "invoice" };
}

function caseKeyOf(g: AnyGroup): string {
  const a = caseAnchor(g);
  return "line" in a ? `line:${a.line.lineKey}` : a.item.sourceId;
}

export function buildDoubtCases(
  finalGroups: (AnyGroup & { kind: TriageKind })[],
  candidates: AnyGroup[],
): DoubtCase[] {
  // Bronnen die al vastliggen in een voorstel van de code: daar mag Claude niet aan komen.
  const taken = new Set(finalGroups.filter((g) => g.kind === "proposal").flatMap(groupResources));

  const order = (a: AnyGroup, b: AnyGroup) =>
    b.score.score - a.score.score || groupKey(a).localeCompare(groupKey(b));

  const cases: DoubtCase[] = [];
  for (const doubt of finalGroups.filter((g) => g.kind === "doubt")) {
    const key = groupKey(doubt);
    const own = new Set(groupResources(doubt));
    const seen = new Set([key]);
    const alternatives: AnyGroup[] = [];
    for (const c of [...candidates].sort(order)) {
      const ck = groupKey(c);
      if (seen.has(ck)) continue;
      const res = groupResources(c);
      if (!res.some((r) => own.has(r))) continue; // deelt niets met de twijfelgroep
      if (res.some((r) => taken.has(r))) continue; // botst met een voorstel van de code
      seen.add(ck);
      alternatives.push(c);
    }
    const all = [doubt, ...alternatives].slice(0, MAX_CASE_CANDIDATES);
    cases.push({
      rule: doubt.rule,
      caseKey: caseKeyOf(doubt),
      candidates: all.map((group, i) => ({ label: CASE_LABELS[i], group })),
    });
  }
  return cases;
}
