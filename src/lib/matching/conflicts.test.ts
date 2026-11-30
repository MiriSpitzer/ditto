import { describe, expect, it } from "vitest";
import { resolveAcrossRules } from "./conflicts";

type G = {
  name: string;
  rule: "openPayments" | "paymentInCosts" | "suspenseAccount";
  kind: "proposal" | "doubt";
  score: { score: number };
  invoices: { id: number }[];
  payments?: { id: number }[];
};

const g = (name: string, rule: G["rule"], kind: G["kind"], score: number, invoiceIds: number[], paymentIds?: number[]): G => ({
  name,
  rule,
  kind,
  score: { score },
  invoices: invoiceIds.map((id) => ({ id })),
  payments: paymentIds?.map((id) => ({ id })),
});

const names = (r: ReturnType<typeof resolveAcrossRules<G>>) => r.groups.map((x) => `${x.name}:${x.kind}${x.contested ? "!" : ""}`);

describe("resolveAcrossRules", () => {
  it("zonder gedeelde posten verandert er niets", () => {
    const r = resolveAcrossRules([g("a", "openPayments", "proposal", 90, [1], [2]), g("b", "paymentInCosts", "doubt", 60, [3])]);
    expect(names(r)).toEqual(["a:proposal", "b:doubt"]);
    expect(r.stats).toEqual({ conflicts: 0, dropped: 0, contested: 0 });
  });

  it("twijfel tegen twijfel: hoogste score blijft (het geval uit dossier 4)", () => {
    const r = resolveAcrossRules([g("r1", "openPayments", "doubt", 60, [7], [8]), g("r2", "paymentInCosts", "doubt", 65, [7])]);
    expect(names(r)).toEqual(["r2:doubt"]);
    expect(r.stats).toEqual({ conflicts: 1, dropped: 1, contested: 0 });
  });

  it("voorstel tegen twijfel: het voorstel blijft, ook als de twijfel een hogere score heeft", () => {
    const r = resolveAcrossRules([g("zeker", "suspenseAccount", "proposal", 80, [5]), g("zwak", "openPayments", "doubt", 95, [5], [6])]);
    expect(names(r)).toEqual(["zeker:proposal"]);
  });

  it("voorstel tegen voorstel: de gekozen groep wordt betwist (twijfel), de andere valt weg", () => {
    const r = resolveAcrossRules([g("r1", "openPayments", "proposal", 90, [5], [6]), g("r3", "suspenseAccount", "proposal", 100, [5])]);
    expect(names(r)).toEqual(["r3:doubt!"]);
    expect(r.stats).toEqual({ conflicts: 1, dropped: 1, contested: 1 });
  });

  it("gelijke score: regel 1 gaat voor regel 2 en 3", () => {
    const r = resolveAcrossRules([g("r3", "suspenseAccount", "doubt", 70, [5]), g("r1", "openPayments", "doubt", 70, [5], [6])]);
    expect(names(r)).toEqual(["r1:doubt"]);
  });

  it("een groep die met twee gekozen groepen botst, telt twee conflicten maar valt één keer weg", () => {
    const r = resolveAcrossRules([
      g("a", "paymentInCosts", "proposal", 90, [1]),
      g("b", "suspenseAccount", "proposal", 90, [2]),
      g("c", "openPayments", "proposal", 85, [1, 2], [3]),
    ]);
    expect(names(r)).toEqual(["a:doubt!", "b:doubt!"]);
    expect(r.stats).toEqual({ conflicts: 2, dropped: 1, contested: 2 });
  });

  it("ook een betaling (niet enkel een factuur) kan botsen", () => {
    const r = resolveAcrossRules([g("x", "openPayments", "proposal", 90, [1], [9]), g("y", "openPayments", "doubt", 50, [2], [9])]);
    expect(names(r)).toEqual(["x:proposal"]);
  });

  it("zelfde input in andere volgorde: zelfde keuze (reproduceerbaar)", () => {
    const input = [
      g("p", "openPayments", "doubt", 70, [1], [2]),
      g("q", "paymentInCosts", "doubt", 70, [1]),
      g("s", "suspenseAccount", "proposal", 85, [3]),
    ];
    const a = names(resolveAcrossRules(input)).sort();
    const b = names(resolveAcrossRules([...input].reverse())).sort();
    expect(b).toEqual(a);
  });
});
