import { describe, expect, it } from "vitest";
import { buildDoubtCases, groupKey, type AnyGroup } from "./doubt-cases";
import { applyClaudeAnswers, type ClaudeDecision } from "./validate";

// Minimale groepen met verzonnen data: enkel wat validate en buildDoubtCases gebruiken.
const item = (id: number) => ({ id, sourceId: `src-${id}` });
function rule1(score: number, paymentIds: number[], invoiceIds: number[], differenceCents = 0, partial = false): AnyGroup {
  const details = partial ? [{ criterion: "partialPayment", points: 40 }] : [];
  return {
    rule: "openPayments", payments: paymentIds.map(item), invoices: invoiceIds.map(item),
    score: { score, differenceCents, details },
  } as unknown as AnyGroup;
}
const as = (g: AnyGroup, kind: "proposal" | "doubt") => ({ ...g, kind });
const settings = { maxDifferenceCents: 100 };
const answer = (choice: "A" | "B" | "C" | null, confidence: "high" | "medium" | "low", llmCallId = 1): ClaudeDecision =>
  ({ choice, confidence, llmCallId });

/** Groepen + kandidaten → gevallen → antwoorden toepassen. */
function run(groups: ReturnType<typeof as>[], candidates: AnyGroup[], decisions: ClaudeDecision[]) {
  const cases = buildDoubtCases(groups, candidates);
  return applyClaudeAnswers(groups, cases, decisions, settings);
}
const summary = (gs: ReturnType<typeof run>["groups"]) =>
  gs.map((g) => `${groupKey(g)}=${g.kind}/${g.decidedBy}/${g.llmCallId}`);

describe("applyClaudeAnswers", () => {
  const doubt = rule1(60, [1], [10]);

  it("geen antwoord: twijfel blijft, zonder llmCallId", () => {
    const r = run([as(doubt, "doubt")], [doubt], [null]);
    expect(summary(r.groups)).toEqual([`${groupKey(doubt)}=doubt/code/null`]);
  });

  it("geen kandidaat: afgewezen, bewaard met llmCallId", () => {
    const r = run([as(doubt, "doubt")], [doubt], [answer(null, "high", 7)]);
    expect(summary(r.groups)).toEqual([`${groupKey(doubt)}=rejected/code/7`]);
    expect(r.stats.rejected).toBe(1);
  });

  it("medium of low: twijfel blijft, met llmCallId", () => {
    const r = run([as(doubt, "doubt")], [doubt], [answer("A", "medium", 7)]);
    expect(summary(r.groups)).toEqual([`${groupKey(doubt)}=doubt/code/7`]);
    expect(r.stats.promoted).toBe(0);
  });

  it("medium op een alternatief: dat alternatief wordt de getoonde twijfel", () => {
    const alt = rule1(55, [1], [11]);
    const r = run([as(doubt, "doubt")], [doubt, alt], [answer("B", "medium", 7)]);
    expect(summary(r.groups)).toEqual([`${groupKey(alt)}=doubt/code/7`]);
    expect(r.stats.swapped).toBe(1);
  });

  it("alternatief deelt een post met een andere bewaarde groep: A blijft, zonder suggestie", () => {
    const other = rule1(58, [2], [11]); // andere twijfel die factuur 11 gebruikt
    const alt = rule1(55, [1], [11]);
    const cases = [{ rule: "openPayments" as const, caseKey: "src-1", candidates: [
      { label: "A" as const, group: doubt },
      { label: "B" as const, group: alt },
    ] }];
    const r = applyClaudeAnswers([as(doubt, "doubt"), as(other, "doubt")], cases, [answer("B", "low", 7)], settings);
    expect(summary(r.groups)).toEqual([`${groupKey(doubt)}=doubt/code/null`, `${groupKey(other)}=doubt/code/null`]);
    expect(r.stats.swapBlocked).toBe(1);
  });

  it("high op A: voorstel via Claude", () => {
    const r = run([as(doubt, "doubt")], [doubt], [answer("A", "high", 7)]);
    expect(summary(r.groups)).toEqual([`${groupKey(doubt)}=proposal/claude/7`]);
    expect(r.stats.promoted).toBe(1);
  });

  it("high op een alternatief: dat wordt het voorstel, A valt weg", () => {
    const alt = rule1(55, [1], [11]); // zelfde betaling, andere factuur
    const r = run([as(doubt, "doubt")], [doubt, alt], [answer("B", "high", 7)]);
    expect(summary(r.groups)).toEqual([`${groupKey(alt)}=proposal/claude/7`]);
    expect(r.stats.dropped).toBe(1);
  });

  it("verschil boven de drempel zonder deelbetaling: niet aanvaard", () => {
    const big = rule1(60, [1], [10], 500);
    const r = run([as(big, "doubt")], [big], [answer("A", "high")]);
    expect(r.groups[0].kind).toBe("doubt");
    expect(r.stats.invalid).toEqual({ difference: 1 });
  });

  it("deelbetaling met bewijs: verschil boven de drempel mag", () => {
    const partial = rule1(60, [1], [10], 50_000, true);
    const r = run([as(partial, "doubt")], [partial], [answer("A", "high")]);
    expect(r.groups[0].kind).toBe("proposal");
  });

  it("onbekend label: niet aanvaard", () => {
    const r = run([as(doubt, "doubt")], [doubt], [answer("C", "high")]);
    expect(r.groups[0].kind).toBe("doubt");
    expect(r.stats.invalid).toEqual({ unknownLabel: 1 });
  });

  it("botsing met een voorstel van de code: niet aanvaard", () => {
    const proposal = as(rule1(95, [5], [11]), "proposal");
    const cases = [{ rule: "openPayments" as const, caseKey: "src-1", candidates: [
      { label: "A" as const, group: doubt },
      { label: "B" as const, group: rule1(55, [1], [11]) }, // raakt factuur 11 van het voorstel
    ] }];
    const r = applyClaudeAnswers([proposal, as(doubt, "doubt")], cases, [answer("B", "high")], settings);
    expect(r.stats.invalid).toEqual({ clashesWithProposal: 1 });
    expect(r.groups.map((g) => g.kind)).toEqual(["proposal", "doubt"]);
  });

  it("twee keuzes van Claude die een post delen: geen van beide wordt een voorstel", () => {
    const d1 = rule1(60, [1], [10]);
    const d2 = rule1(60, [2], [11]);
    const shared = rule1(50, [2], [10]); // alternatief in beide gevallen
    const r = run([as(d1, "doubt"), as(d2, "doubt")], [d1, d2, shared], [answer("A", "high", 1), answer("B", "high", 2)]);
    // geval 1 kiest d1 (factuur 10), geval 2 kiest shared (ook factuur 10): botsing
    expect(r.groups.map((g) => g.kind)).toEqual(["doubt", "doubt"]);
    expect(r.stats.invalid).toEqual({ clashesWithOtherChoice: 2 });
  });

  it("dezelfde groep in twee gevallen gekozen: één voorstel", () => {
    const d1 = rule1(60, [1], [10]);
    const d2 = rule1(60, [2], [11]);
    const both = rule1(50, [1, 2], [10, 11]); // deelt met d1 én d2
    const r = run([as(d1, "doubt"), as(d2, "doubt")], [d1, d2, both], [answer("B", "high", 1), answer("B", "high", 2)]);
    expect(summary(r.groups)).toEqual([`${groupKey(both)}=proposal/claude/1`]);
    expect(r.stats).toMatchObject({ promoted: 1, dropped: 2 });
  });

  it("voorstellen van de code blijven ongemoeid", () => {
    const proposal = rule1(95, [5], [15]);
    const r = run([as(proposal, "proposal"), as(doubt, "doubt")], [proposal, doubt], [answer(null, "low")]);
    expect(summary(r.groups)[0]).toBe(`${groupKey(proposal)}=proposal/code/null`);
  });
});
