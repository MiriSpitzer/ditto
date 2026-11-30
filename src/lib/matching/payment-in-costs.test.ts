// Verzonnen testdata (harde regel 9): geen echte dossiers, partijen of bedragen.
import { beforeEach, describe, expect, it } from "vitest";
import { nameMatch, nameTokens, type BankLine, type MatchItem, type MatchSettings } from "./candidates";
import { matchPaymentsInCosts } from "./payment-in-costs";
import { triage } from "./triage";

const settings: MatchSettings = { daysBefore: 365, daysAfter: 30, maxDifferenceCents: 100, highThreshold: 80, lowThreshold: 40 };
const day = (d: string) => new Date(`${d}T00:00:00Z`);

let nextId = 1;
beforeEach(() => {
  nextId = 1;
});

/** Open aankoopfactuur: credit bij de leverancier, dus negatief. */
function inv(cents: number, supplier: string, over: Partial<MatchItem> = {}): MatchItem {
  const id = nextId++;
  return {
    id,
    sourceId: `src-${id}`,
    identifier: `2026_AK_${id}_0`,
    partyKind: "supplier",
    partySourceId: supplier,
    documentType: "Invoice",
    documentNumber: String(202600000 + id),
    documentDate: day("2026-03-01"),
    ogm: null,
    description: null,
    signedCents: -cents,
    ...over,
  };
}

/** Banklijn op klasse 6: kost = debet, dus positief. */
function line(cents: number, description: string | null, over: Partial<BankLine> = {}): BankLine {
  return {
    lineKey: `tx-${nextId++}#L604#-#debit#${cents}#h#1`,
    journalCode: "BNK",
    documentNumber: "45",
    documentDate: day("2026-03-12"),
    ledgerNumber: "604000",
    description,
    signedCents: cents,
    ...over,
  };
}

const names = new Map([
  ["colruyt", "Colruyt Group NV"],
  ["kroon", "Brasserie De Kroon BV"],
  ["delhaize", "Delhaize Le Lion SA"],
  ["other", "Proximus NV"],
]);

describe("nameTokens / nameMatch", () => {
  it("rechtsvormen, lidwoorden en algemene woorden tellen niet", () => {
    expect([...nameTokens("Colruyt Group NV")]).toEqual(["colruyt"]);
    expect([...nameTokens("Brasserie De Kroon BV")]).toEqual(["brasserie", "kroon"]);
    expect([...nameTokens("Café Élan 2000 SRL")]).toEqual(["cafe", "elan"]);
  });

  it("volledig, gedeeltelijk of geen", () => {
    expect(nameMatch("COLRUYT 1234 HALLE", "Colruyt Group NV")).toBe("full");
    expect(nameMatch("KROON GENT", "Brasserie De Kroon BV")).toBe("partial");
    expect(nameMatch("BRASSERIE DE KROON", "Brasserie De Kroon BV")).toBe("full");
    expect(nameMatch("DELHAIZE", "Colruyt Group NV")).toBeNull();
  });

  it("enkel hele woorden: geen treffer in een langer woord", () => {
    expect(nameMatch("KROONLUCHTERS BVBA", "Brasserie De Kroon BV")).toBeNull();
  });

  it("geen tekst of een naam zonder betekenisvolle woorden: geen treffer", () => {
    expect(nameMatch(null, "Colruyt Group NV")).toBeNull();
    expect(nameMatch("NV DE GROUP", "NV De Group")).toBeNull();
  });
});

describe("matchPaymentsInCosts", () => {
  it("restaurantvoorbeeld: zelfde bedrag + naam = voorstel", () => {
    const f = inv(8540, "kroon");
    const l = line(8540, "BRASSERIE DE KROON GENT 12/03");
    const { groups } = matchPaymentsInCosts([l], [f], names, settings);
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.partySourceId).toBe("kroon");
    expect(g.invoices[0].id).toBe(f.id);
    expect(g.requiresReview).toBe(false);
    expect(g.score.details.map((d) => d.criterion)).toEqual(["exactAmount", "nameFull", "unique", "recent"]);
    expect(triage(g, settings)).toBe("proposal");
    expect(g.instruction).toBe(
      `Boek de banklijn van uittreksel BNK 45 (12/03/2026, € 85,40, nu op rekening 604000) om naar deze leverancier ` +
      `en punt af met factuur ${f.identifier} (01/03/2026, € 85,40).`,
    );
  });

  it("zelfde bedrag zonder naam of referentie: hoogstens twijfel, ook met een hoge score", () => {
    const { groups } = matchPaymentsInCosts([line(8540, "BETALING KAART 1234")], [inv(8540, "colruyt")], names, settings);
    expect(groups[0].requiresReview).toBe(true);
    expect(groups[0].score.score).toBe(80); // exact + uniek + recent
    expect(triage(groups[0], settings)).toBe("doubt");
  });

  it("factuurnummer in de omschrijving telt als bewijs, ook zonder naam", () => {
    const f = inv(12100, "other", { documentNumber: "FA-778812" });
    const { groups } = matchPaymentsInCosts([line(12100, "FACTUUR FA778812")], [f], names, settings);
    expect(groups[0].requiresReview).toBe(false);
    expect(groups[0].score.details.map((d) => d.criterion)).toContain("referenceAll");
  });

  it("twee leveranciers met hetzelfde bedrag: de naam beslist, niet uniek", () => {
    const fColruyt = inv(4999, "colruyt");
    const fDelhaize = inv(4999, "delhaize");
    const { groups } = matchPaymentsInCosts([line(4999, "COLRUYT HALLE")], [fDelhaize, fColruyt], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].invoices[0].id).toBe(fColruyt.id);
    expect(groups[0].alternatives).toBe(1);
    expect(groups[0].tie).toBe(false);
  });

  it("terugbetaling: creditlijn op klasse 6 ↔ creditnota van een leverancier", () => {
    const cn = inv(-2500, "colruyt", { documentType: "CreditNote" }); // creditnota = debet bij leverancier
    const refund = line(-2500, "TERUGBETALING COLRUYT");
    const { groups } = matchPaymentsInCosts([refund], [cn], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].instruction).toContain("creditnota");
  });

  it("een kost past niet bij een creditnota, een terugbetaling niet bij een factuur", () => {
    const cn = inv(-2500, "colruyt", { documentType: "CreditNote" });
    expect(matchPaymentsInCosts([line(2500, "COLRUYT")], [cn], names, settings).groups).toHaveLength(0);
    expect(matchPaymentsInCosts([line(-2500, "COLRUYT")], [inv(2500, "colruyt")], names, settings).groups).toHaveLength(0);
  });

  it("enkel leveranciersfacturen en enkel lijnen op klasse 6", () => {
    const customerInv = { ...inv(8540, "kroon"), partyKind: "customer" as const };
    expect(matchPaymentsInCosts([line(8540, "KROON")], [customerInv], names, settings).groups).toHaveLength(0);
    expect(matchPaymentsInCosts([line(8540, "KROON", { ledgerNumber: "499000" })], [inv(8540, "kroon")], names, settings).groups)
      .toHaveLength(0);
  });

  it("verschil binnen de drempel mag (met naam), erboven niet", () => {
    expect(matchPaymentsInCosts([line(8590, "KROON")], [inv(8540, "kroon")], names, settings).groups).toHaveLength(1);
    expect(matchPaymentsInCosts([line(8700, "KROON")], [inv(8540, "kroon")], names, settings).groups).toHaveLength(0);
  });

  it("verschil zonder naam of referentie = toeval: geen groep", () => {
    expect(matchPaymentsInCosts([line(8590, "BETALING KAART")], [inv(8540, "kroon")], names, settings).groups).toHaveLength(0);
  });

  it("een toevallige kandidaat (verschil, geen naam) houdt een echte niet van 'uniek' af", () => {
    const real = inv(8540, "kroon");
    const noise = inv(8560, "other"); // 20 cent verschil, naam staat niet in de tekst
    const { groups } = matchPaymentsInCosts([line(8540, "KROON")], [real, noise], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].alternatives).toBe(0);
    expect(groups[0].score.details.map((d) => d.criterion)).toContain("unique");
  });

  it("factuur buiten het datumvenster telt niet", () => {
    const old = inv(8540, "kroon", { documentDate: day("2024-01-01") });
    expect(matchPaymentsInCosts([line(8540, "KROON")], [old], names, settings).groups).toHaveLength(0);
  });

  it("twee banklijnen voor één factuur: maar één wordt gekozen, en bij gelijke score een tie", () => {
    const f = inv(8540, "kroon");
    const { groups } = matchPaymentsInCosts([line(8540, "KROON"), line(8540, "KROON")], [f], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].tie).toBe(true);
    expect(triage(groups[0], settings)).toBe("doubt");
  });

  it("zelfde input, zelfde output (reproduceerbaar)", () => {
    const items = [inv(4999, "colruyt"), inv(4999, "delhaize"), inv(8540, "kroon")];
    const lines = [line(4999, "COLRUYT"), line(8540, "KROON"), line(4999, "DELHAIZE")];
    const a = matchPaymentsInCosts(lines, items, names, settings);
    const b = matchPaymentsInCosts([...lines].reverse(), [...items].reverse(), names, settings);
    expect(b).toEqual(a);
  });
});
