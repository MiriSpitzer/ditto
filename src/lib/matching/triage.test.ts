import { describe, expect, it } from "vitest";
import { triage, triageAll } from "./triage";

const thresholds = { highThreshold: 80, lowThreshold: 40 };
const g = (score: number, tie = false) => ({ score: { score }, tie });

describe("triage", () => {
  it("grenzen: ≥ high = voorstel, < low = weg, daartussen = twijfel", () => {
    expect(triage(g(100), thresholds)).toBe("proposal");
    expect(triage(g(80), thresholds)).toBe("proposal");
    expect(triage(g(79), thresholds)).toBe("doubt");
    expect(triage(g(40), thresholds)).toBe("doubt");
    expect(triage(g(39), thresholds)).toBeNull();
  });

  it("een tie is nooit een voorstel, maar valt ook niet weg boven low", () => {
    expect(triage(g(100, true), thresholds)).toBe("doubt");
    expect(triage(g(39, true), thresholds)).toBeNull();
  });

  it("requiresReview is nooit een voorstel, maar valt ook niet weg boven low", () => {
    expect(triage({ ...g(100), requiresReview: true }, thresholds)).toBe("doubt");
    expect(triage({ ...g(39), requiresReview: true }, thresholds)).toBeNull();
    expect(triage({ ...g(100), requiresReview: false }, thresholds)).toBe("proposal");
  });

  it("low = high: geen twijfelzone", () => {
    const same = { highThreshold: 60, lowThreshold: 60 };
    expect(triage(g(60), same)).toBe("proposal");
    expect(triage(g(59), same)).toBeNull();
  });

  it("weigert low > high", () => {
    expect(() => triage(g(50), { highThreshold: 40, lowThreshold: 80 })).toThrow("Ongeldige drempels");
  });
});

describe("triageAll", () => {
  it("houdt de volgorde, voegt kind toe en laat weg wat onder low valt", () => {
    const out = triageAll([g(90), g(10), g(50), g(85, true)], thresholds);
    expect(out.map((o) => [o.score.score, o.kind])).toEqual([
      [90, "proposal"],
      [50, "doubt"],
      [85, "doubt"],
    ]);
  });
});
