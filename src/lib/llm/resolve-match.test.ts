import { describe, expect, it } from "vitest";
import type { BankLine, MatchItem, ScoreDetail } from "@/src/lib/matching/candidates";
import { buildDoubtCases, type AnyGroup } from "@/src/lib/matching/doubt-cases";
import {
  amountText,
  answerSchema,
  buildCaseInput,
  buildUserMessage,
  filterDescription,
  reasonProblems,
  validIban,
} from "./resolve-match";

// Verzonnen testdata.
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
function item(id: number, over: Partial<MatchItem>): MatchItem {
  return {
    id, sourceId: `src-${id}`, identifier: `2026_X_${id}_1`, partyKind: "supplier", partySourceId: "sup-1",
    documentType: "Invoice", documentNumber: `26/00${id}`, documentDate: d("2026-03-01"),
    ogm: null, description: null, signedCents: -125000, ...over,
  };
}
const line: BankLine = {
  lineKey: "tx-1#610000#-#debit#125000#abc#0", journalCode: "BNK", documentNumber: "12",
  documentDate: d("2026-03-04"), ledgerNumber: "610000",
  description: "DOMICILIERING VASTGOED NOORD HUUR 03/2026 BE68 5390 0754 7034", signedCents: 125000,
};
const score = (differenceCents: number, details: ScoreDetail["criterion"][]) =>
  ({ score: 60, differenceCents, details: details.map((criterion) => ({ criterion, points: 10 })) });

function bankGroup(invoice: MatchItem, details: ScoreDetail["criterion"][]): AnyGroup {
  return {
    rule: "paymentInCosts", partyKind: invoice.partyKind, partySourceId: invoice.partySourceId,
    bankLine: line, invoices: [invoice], alternatives: 1, score: score(0, details),
    tie: true, requiresReview: false, instruction: "",
  };
}
function rule1(payments: MatchItem[], invoices: MatchItem[], differenceCents = 0): AnyGroup {
  return {
    rule: "openPayments", partyKind: invoices[0].partyKind, partySourceId: invoices[0].partySourceId,
    payments, invoices, alternatives: 0, partial: false,
    score: score(differenceCents, ["exactAmount", "unique"]), tie: false, requiresReview: false, instruction: "",
  };
}
const names = (_kind: string, sourceId: string) => (sourceId === "sup-1" ? "Vastgoed Noord BV" : null);
const doubt = (g: AnyGroup) => ({ ...g, kind: "doubt" as const });

describe("filterDescription", () => {
  it("vervangt een IBAN, met of zonder spaties, en laat de rest staan", () => {
    expect(filterDescription("HUUR BE68 5390 0754 7034 MAART")).toBe("HUUR [IBAN] MAART");
    expect(filterDescription("van NL91ABNA0417164300")).toBe("van [IBAN]");
  });

  it("laat iets dat op een IBAN lijkt maar de controle niet haalt staan", () => {
    expect(filterDescription("REF FA20 2600 3100 0000")).toBe("REF FA20 2600 3100 0000");
  });

  it("vervangt oude rekeningnummers en e-mailadressen, laat de gestructureerde mededeling staan", () => {
    expect(filterDescription("539-0075470-34 info@voorbeeld.be +++123/4567/89012+++"))
      .toBe("[REKENING] [EMAIL] +++123/4567/89012+++");
  });

  it("leeg blijft null", () => {
    expect(filterDescription(null)).toBeNull();
    expect(filterDescription("  ")).toBeNull();
  });

  it("IBAN-controle", () => {
    expect(validIban("BE68539007547034")).toBe(true);
    expect(validIban("BE68539007547035")).toBe(false);
  });
});

describe("amountText", () => {
  it("richting in woorden, zonder teken", () => {
    expect(amountText(125000, "payment")).toBe("€ 1.250,00 betaald");
    expect(amountText(-125000, "payment")).toBe("€ 1.250,00 ontvangen");
    expect(amountText(121000, "invoice")).toBe("€ 1.210,00 te ontvangen");
    expect(amountText(-121000, "invoice")).toBe("€ 1.210,00 te betalen");
  });
});

describe("buildCaseInput", () => {
  const march = item(31, { description: "Huur maart 2026" });
  const feb = item(21, { documentDate: d("2026-02-01"), description: "Huur februari 2026" });
  const openPayment = item(40, { documentType: "Payment", documentDate: d("2026-03-02"), signedCents: 125000 });

  it("banklijn als anker, namen mee, gefilterde omschrijving, feiten en dagen", () => {
    const a = bankGroup(march, ["exactAmount", "nameFull", "unique"]);
    const b = bankGroup(feb, ["exactAmount", "nameFull"]);
    const [c] = buildDoubtCases([doubt(a)], [a, b]);
    const input = buildCaseInput(c, names);

    expect(input.regel).toBe("betaling rechtstreeks in kosten");
    expect(input.anker).toEqual({
      soort: "banklijn", datum: "2026-03-04", bedrag: "€ 1.250,00 betaald", rekening: "610000",
      omschrijving: "DOMICILIERING VASTGOED NOORD HUUR 03/2026 [IBAN]",
    });
    const [ka, kb] = input.kandidaten;
    expect(ka.label).toBe("A");
    expect(ka.banklijn).toBeUndefined(); // de banklijn is het anker
    expect(ka.bevatAnker).toBe(true);
    expect(ka.facturen?.[0]).toMatchObject({ partij: "Vastgoed Noord BV", nummer: "26/0031", dagenVoorBetaling: 3 });
    expect(ka.feiten).toEqual(["bedrag sluit exact", "naam in omschrijving", "factuurreferentie niet in omschrijving"]);
    expect(kb.facturen?.[0].dagenVoorBetaling).toBe(31);
  });

  it("alternatief uit regel 1 zonder het anker: bevatAnker false, met betaling en naam", () => {
    const a = bankGroup(march, ["exactAmount", "nameFull"]);
    const alt = rule1([openPayment], [march]);
    const [c] = buildDoubtCases([doubt(a)], [a, alt]);
    const kb = buildCaseInput(c, names).kandidaten[1];

    expect(kb.bevatAnker).toBe(false);
    expect(kb.voorstel).toBe("betaling afpunten met de factuur (het anker hoort er dan niet bij)");
    expect(kb.betalingen?.[0]).toMatchObject({ soort: "betaling", partij: "Vastgoed Noord BV", bedrag: "€ 1.250,00 betaald" });
    expect(kb.facturen?.[0].dagenVoorBetaling).toBe(1);
  });

  it("regel 1 zonder banklijn: geen partijnamen, het anker staat niet nog eens in de kandidaat", () => {
    const g = rule1([openPayment], [march]);
    const [c] = buildDoubtCases([doubt(g)], [g]);
    const input = buildCaseInput(c, names);

    expect(input.anker).toMatchObject({ soort: "betaling", nummer: "26/0040" });
    expect(input.anker).not.toHaveProperty("partij");
    const [ka] = input.kandidaten;
    expect(ka.betalingen).toBeUndefined();
    expect(ka.facturen?.[0]).not.toHaveProperty("partij");
    expect(ka.partijsoort).toBe("leverancier");
  });

  it("verschil is absoluut", () => {
    const g = rule1([openPayment], [march], -50);
    const [c] = buildDoubtCases([doubt(g)], [g]);
    expect(buildCaseInput(c, names).kandidaten[0].verschil).toBe("€ 0,50");
  });

  it("zelfde geval = zelfde user message", () => {
    const a = bankGroup(march, ["exactAmount"]);
    const [c] = buildDoubtCases([doubt(a)], [a]);
    expect(buildUserMessage(buildCaseInput(c, names))).toBe(buildUserMessage(buildCaseInput(c, names)));
  });
});

describe("reasonProblems", () => {
  it("een reden voor de boekhouder is bruikbaar", () => {
    expect(reasonProblems("De mededeling vermeldt factuur 26/0031; het bedrag van € 1.250,00 sluit exact.")).toEqual([]);
    expect(reasonProblems("Betaling van Garage A en zonen, factuur 2026-045.")).toEqual([]); // losse letter A mag
  });

  it("verwijzingen naar de vraag of de code zijn niet bruikbaar", () => {
    expect(reasonProblems("Kandidaat B is identiek aan A.")).toEqual(["kandidaat"]);
    expect(reasonProblems("Zowel A als D sluiten, B of C ook.")).toEqual(["labels"]);
    expect(reasonProblems("Het anker hoort bij regel 1.")).toEqual(["regel + cijfer", "anker"]);
    expect(reasonProblems("bevatAnker is false")).toEqual(["veldnaam"]);
    expect(reasonProblems("  ")).toEqual(["lege reden"]);
  });
});

describe("answerSchema", () => {
  const a = bankGroup(item(31, {}), ["exactAmount"]);
  const b = bankGroup(item(21, {}), ["exactAmount"]);
  const [c] = buildDoubtCases([doubt(a)], [a, b]);
  const schema = answerSchema(c);

  it("aanvaardt een label uit het geval of null", () => {
    expect(schema.safeParse({ choice: "B", confidence: "high", reason: "x" }).success).toBe(true);
    expect(schema.safeParse({ choice: null, confidence: "low", reason: "x" }).success).toBe(true);
  });

  it("weigert een label dat niet in het geval zit, of een onbekende zekerheid", () => {
    expect(schema.safeParse({ choice: "C", confidence: "high", reason: "x" }).success).toBe(false);
    expect(schema.safeParse({ choice: "A", confidence: "zeker", reason: "x" }).success).toBe(false);
  });
});
