import { describe, expect, it } from "vitest";
import { MAX_CASE_CANDIDATES, buildDoubtCases, groupKey, type AnyGroup } from "./doubt-cases";

// Minimale groepen: enkel de velden die buildDoubtCases gebruikt.
const item = (id: number) => ({ id, sourceId: `src-${id}` });
function rule1(score: number, paymentIds: number[], invoiceIds: number[]): AnyGroup {
  return { rule: "openPayments", payments: paymentIds.map(item), invoices: invoiceIds.map(item), score: { score } } as unknown as AnyGroup;
}
function bank(rule: "paymentInCosts" | "suspenseAccount", score: number, lineKey: string, invoiceId: number): AnyGroup {
  return { rule, bankLine: { lineKey }, invoices: [item(invoiceId)], score: { score } } as unknown as AnyGroup;
}
const as = (g: AnyGroup, kind: "proposal" | "doubt") => ({ ...g, kind });
const keys = (c: ReturnType<typeof buildDoubtCases>[number]) => c.candidates.map((x) => `${x.label}:${groupKey(x.group)}`);

describe("buildDoubtCases", () => {
  it("enkel twijfel wordt een geval; een voorstel niet", () => {
    const p = rule1(90, [1], [2]);
    const d = rule1(60, [3], [4]);
    const cases = buildDoubtCases([as(p, "proposal"), as(d, "doubt")], [p, d]);
    expect(cases).toHaveLength(1);
    expect(cases[0].caseKey).toBe("src-3");
  });

  it("twijfelgroep is altijd A, alternatieven die een post delen volgen op score", () => {
    const chosen = rule1(60, [1], [10]);
    const altLow = rule1(40, [1], [11]); // zelfde betaling, andere factuur
    const altHigh = rule1(55, [1], [12]);
    const unrelated = rule1(99, [2], [13]);
    const [c] = buildDoubtCases([as(chosen, "doubt")], [altLow, chosen, unrelated, altHigh]);
    expect(keys(c)).toEqual([
      `A:${groupKey(chosen)}`,
      `B:${groupKey(altHigh)}`,
      `C:${groupKey(altLow)}`,
    ]);
  });

  it("alternatief dat botst met een voorstel van de code valt weg", () => {
    const proposal = rule1(95, [5], [11]);
    const doubt = rule1(60, [1], [10]);
    const clash = rule1(55, [1], [11]); // deelt betaling 1 met de twijfel, maar factuur 11 ligt vast
    const [c] = buildDoubtCases([as(proposal, "proposal"), as(doubt, "doubt")], [proposal, doubt, clash]);
    expect(c.candidates).toHaveLength(1);
  });

  it("alternatieven uit een andere regel tellen mee (zelfde factuur)", () => {
    const doubt = bank("paymentInCosts", 65, "line-1", 7);
    const otherRule = rule1(60, [3], [7]);
    const [c] = buildDoubtCases([as(doubt, "doubt")], [doubt, otherRule]);
    expect(c.caseKey).toBe("line:line-1");
    expect(c.candidates.map((x) => x.group.rule)).toEqual(["paymentInCosts", "openPayments"]);
  });

  it("hoogstens MAX_CASE_CANDIDATES kandidaten, labels A–E", () => {
    const doubt = rule1(60, [1], [10]);
    const alts = [11, 12, 13, 14, 15, 16].map((inv, i) => rule1(50 - i, [1], [inv]));
    const [c] = buildDoubtCases([as(doubt, "doubt")], [doubt, ...alts]);
    expect(c.candidates).toHaveLength(MAX_CASE_CANDIDATES);
    expect(c.candidates.map((x) => x.label)).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("caseKey: banklijn, enige betaling, of anders de enige factuur", () => {
    const multiPay = rule1(60, [1, 2], [10]);
    expect(buildDoubtCases([as(multiPay, "doubt")], [multiPay])[0].caseKey).toBe("src-10");
  });

  it("zelfde input in andere volgorde: zelfde gevallen", () => {
    const doubt = rule1(60, [1], [10]);
    const alts = [rule1(50, [1], [11]), rule1(50, [1], [12]), rule1(45, [2], [10])];
    const a = buildDoubtCases([as(doubt, "doubt")], [doubt, ...alts]).map(keys);
    const b = buildDoubtCases([as(doubt, "doubt")], [...alts].reverse().concat(doubt)).map(keys);
    expect(b).toEqual(a);
  });
});
