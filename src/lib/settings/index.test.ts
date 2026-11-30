import { describe, expect, it } from "vitest";
import { resolveSettings } from "./index";

const defaults = { daysBefore: 365, daysAfter: 30, maxDifferenceCents: 100, highThreshold: 80, lowThreshold: 40 };
const empty = { daysBefore: null, daysAfter: null, maxDifferenceCents: null, highThreshold: null, lowThreshold: null };

describe("resolveSettings", () => {
  it("zonder dossier-rij: de defaults", () => {
    expect(resolveSettings(defaults, undefined)).toEqual(defaults);
  });

  it("dossier-rij overschrijft enkel wat ingevuld is", () => {
    expect(resolveSettings(defaults, { ...empty, daysBefore: 540, highThreshold: 85 })).toEqual({
      ...defaults,
      daysBefore: 540,
      highThreshold: 85,
    });
  });

  it("0 is een geldige waarde, geen 'leeg'", () => {
    expect(resolveSettings(defaults, { ...empty, maxDifferenceCents: 0 }).maxDifferenceCents).toBe(0);
  });

  it("geen default-rij: fout", () => {
    expect(() => resolveSettings(undefined, undefined)).toThrow("Geen default-rij");
  });

  it("low > high na samenvoegen: fout", () => {
    expect(() => resolveSettings(defaults, { ...empty, lowThreshold: 90 })).toThrow("Ongeldige drempels");
  });

  it("negatieve waarde: fout", () => {
    expect(() => resolveSettings(defaults, { ...empty, daysAfter: -1 })).toThrow("Ongeldige instelling daysAfter");
  });
});
