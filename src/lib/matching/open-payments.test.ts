// Verzonnen testdata (harde regel 9): geen echte dossiers, partijen of bedragen.
import { beforeEach, describe, expect, it } from "vitest";
import type { MatchItem, MatchSettings } from "./candidates";
import { formatCents } from "./format";
import { MAX_CANDIDATES, matchOpenPayments } from "./open-payments";

const settings: MatchSettings = {
  daysBefore: 365,
  daysAfter: 30,
  maxDifferenceCents: 100,
  highThreshold: 80,
  lowThreshold: 40,
};

let nextId = 1;
beforeEach(() => {
  nextId = 1;
});

const day = (d: string) => new Date(`${d}T00:00:00Z`);

function inv(cents: number, over: Partial<MatchItem> = {}): MatchItem {
  const id = nextId++;
  return {
    id,
    sourceId: `src-${id}`,
    identifier: `2026_VK_${id}_1`,
    partyKind: "customer",
    partySourceId: "party-a",
    documentType: "Invoice",
    documentNumber: String(260000 + id),
    documentDate: day("2026-09-01"),
    ogm: null,
    description: null,
    signedCents: cents,
    ...over,
  };
}

const pay = (cents: number, over: Partial<MatchItem> = {}) =>
  inv(-cents, { documentType: "Payment", identifier: `2026_BNK_${nextId}_1`, documentDate: day("2026-10-01"), ...over });

const ids = (items: MatchItem[]) => items.map((i) => i.id);

describe("matchOpenPayments", () => {
  it("1 betaling ↔ 1 factuur met exact bedrag", () => {
    const f = inv(121000);
    const p = pay(121000);
    const { groups } = matchOpenPayments([f, p], settings);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0].payments)).toEqual([p.id]);
    expect(ids(groups[0].invoices)).toEqual([f.id]);
    expect(groups[0].score.differenceCents).toBe(0);
    expect(groups[0].tie).toBe(false);
  });

  it("1 betaling ↔ 2 facturen", () => {
    const f1 = inv(100000);
    const f2 = inv(200000);
    const other = inv(50000); // past niet in de som
    const p = pay(300000);
    const { groups } = matchOpenPayments([f1, f2, other, p], settings);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0].invoices)).toEqual([f1.id, f2.id]);
  });

  it("factuur + creditnota tegen één betaling", () => {
    const f = inv(120000);
    const cn = inv(-20000, { documentType: "CreditNote" });
    const p = pay(100000);
    const { groups } = matchOpenPayments([f, cn, p], settings);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0].invoices)).toEqual([f.id, cn.id]);
  });

  it("2 deelbetalingen ↔ 1 factuur", () => {
    const f = inv(100000);
    const p1 = pay(40000, { documentDate: day("2026-09-15") });
    const p2 = pay(60000, { documentDate: day("2026-10-15") });
    const { groups } = matchOpenPayments([f, p1, p2], settings);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0].payments)).toEqual([p1.id, p2.id]);
    expect(ids(groups[0].invoices)).toEqual([f.id]);
  });

  it("kleinste groep eerst: 1 ↔ 1 wint van een som die toevallig ook klopt", () => {
    const exact = inv(30000);
    const a = inv(10000);
    const b = inv(20000);
    const p = pay(30000);
    const { groups } = matchOpenPayments([exact, a, b, p], settings);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0].invoices)).toEqual([exact.id]);
  });

  it("twee facturen met hetzelfde bedrag: niet uniek en gemarkeerd als tie", () => {
    const f1 = inv(45000);
    const f2 = inv(45000);
    const p = pay(45000);
    const { groups } = matchOpenPayments([f1, f2, p], settings);
    expect(groups).toHaveLength(1); // een betaling kan maar in één groep
    expect(groups[0].alternatives).toBe(1);
    expect(groups[0].tie).toBe(true);
    expect(groups[0].score.details.map((d) => d.criterion)).not.toContain("unique");
  });

  it("referentie in de omschrijving beslist bij gelijke bedragen", () => {
    const f1 = inv(45000, { documentNumber: "260501" });
    const f2 = inv(45000, { documentNumber: "260502" });
    const p = pay(45000, { description: "betaling factuur 260502" });
    const { groups } = matchOpenPayments([f1, f2, p], settings);
    expect(ids(groups[0].invoices)).toEqual([f2.id]);
    expect(groups[0].tie).toBe(false);
  });

  it("enkel binnen dezelfde partij", () => {
    const f = inv(10000, { partySourceId: "party-b" });
    const p = pay(10000);
    expect(matchOpenPayments([f, p], settings).groups).toHaveLength(0);
  });

  it("klant en leverancier met hetzelfde id zijn verschillende partijen", () => {
    const f = inv(10000, { partyKind: "supplier" });
    const p = pay(10000);
    expect(matchOpenPayments([f, p], settings).groups).toHaveLength(0);
  });

  it("verschil boven de drempel: geen groep; binnen de drempel: wel, met verschil in de instructie", () => {
    expect(matchOpenPayments([inv(100000), pay(99800)], settings).groups).toHaveLength(0);
    const { groups } = matchOpenPayments([inv(100000), pay(99950)], settings);
    expect(groups[0].score.differenceCents).toBe(50);
    expect(groups[0].instruction).toContain("Verschil van € 0,50 blijft over.");
  });

  it("factuur buiten het datumvenster telt niet mee", () => {
    const f = inv(10000, { documentDate: day("2025-01-01") });
    const p = pay(10000);
    expect(matchOpenPayments([f, p], settings).groups).toHaveLength(0);
  });

  it("meer dan MAX_CANDIDATES kandidaten: vermelde factuur gaat altijd mee", () => {
    const far = inv(77700, { documentNumber: "269999", documentDate: day("2025-11-01") });
    const near = Array.from({ length: MAX_CANDIDATES + 5 }, () => inv(1000, { documentDate: day("2026-09-30") }));
    const p = pay(77700, { description: "fact 269999" });
    const { groups, stats } = matchOpenPayments([far, ...near, p], settings);
    expect(stats.candidateCapHits).toBeGreaterThan(0);
    expect(ids(groups.find((g) => g.payments[0].id === p.id)!.invoices)).toEqual([far.id]);
  });

  it("Miscellaneous-posten doen niet mee", () => {
    const misc = inv(10000, { documentType: "Miscellaneous" });
    expect(matchOpenPayments([misc, pay(10000)], settings).groups).toHaveLength(0);
  });

  it("zelfde input, zelfde output (reproduceerbaar)", () => {
    const items = [inv(45000), inv(45000), inv(30000), pay(45000), pay(30000)];
    const a = matchOpenPayments(items, settings);
    const b = matchOpenPayments([...items].reverse(), settings);
    expect(b).toEqual(a);
  });

  it("instructie noemt posten, datums en bedragen", () => {
    const f = inv(121000);
    const p = pay(121000);
    const [g] = matchOpenPayments([f, p], settings).groups;
    expect(g.instruction).toBe(
      `Punt af bij deze klant: betaling ${p.identifier} (01/10/2026, € 1.210,00) met factuur ${f.identifier} (01/09/2026, € 1.210,00).`,
    );
  });
});

describe("formatCents", () => {
  it("zonder floats, Belgische notatie", () => {
    expect(formatCents(5)).toBe("€ 0,05");
    expect(formatCents(123456789)).toBe("€ 1.234.567,89");
    expect(formatCents(-1210)).toBe("-€ 12,10");
  });
});
