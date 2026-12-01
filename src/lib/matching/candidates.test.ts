// Verzonnen testdata (harde regel 9): geen echte dossiers, partijen of bedragen.
import { describe, expect, it } from "vitest";
import {
  POINTS,
  describeScore,
  invoiceCandidates,
  expandReferenceRanges,
  mentionsInvoice,
  scoreMatch,
  toSignedCents,
  type MatchItem,
} from "./candidates";

let nextId = 1;
function item(over: Partial<MatchItem>): MatchItem {
  const id = nextId++;
  return {
    id,
    sourceId: `00000000-0000-0000-0000-${String(id).padStart(12, "0")}`,
    identifier: `2026_X_${id}_1`,
    partyKind: "customer",
    partySourceId: "party-a",
    documentType: "Invoice",
    documentNumber: String(260000 + id),
    documentDate: new Date("2026-10-01T00:00:00Z"),
    ogm: null,
    description: null,
    signedCents: 0,
    ...over,
  };
}

const window = { daysBefore: 365, daysAfter: 30 };
const maxDiff = { maxDifferenceCents: 100 };

describe("toSignedCents", () => {
  it("debet positief, credit negatief", () => {
    expect(toSignedCents("debit", 1210)).toBe(1210);
    expect(toSignedCents("credit", 1210)).toBe(-1210);
  });
});

describe("invoiceCandidates", () => {
  const payment = item({ documentType: "Payment", documentDate: new Date("2026-10-15T00:00:00Z"), signedCents: -1000 });

  it("enkel facturen en creditnota's van dezelfde partij", () => {
    const inv = item({ signedCents: 1000 });
    const cn = item({ documentType: "CreditNote", signedCents: -200 });
    const otherParty = item({ partySourceId: "party-b", signedCents: 1000 });
    const otherKind = item({ partyKind: "supplier", signedCents: 1000 });
    const otherPayment = item({ documentType: "Payment", signedCents: -500 });
    const misc = item({ documentType: "Miscellaneous", signedCents: 1000 });
    expect(invoiceCandidates(payment, [inv, cn, otherParty, otherKind, otherPayment, misc], window))
      .toEqual([inv, cn]);
  });

  it("respecteert het datumvenster, grenzen inbegrepen", () => {
    const onStart = item({ documentDate: new Date("2025-10-15T00:00:00Z") }); // exact 365 dagen ervoor
    const tooEarly = item({ documentDate: new Date("2025-10-14T00:00:00Z") });
    const onEnd = item({ documentDate: new Date("2026-11-14T00:00:00Z") }); // exact 30 dagen erna
    const tooLate = item({ documentDate: new Date("2026-11-15T00:00:00Z") });
    expect(invoiceCandidates(payment, [onStart, tooEarly, onEnd, tooLate], window)).toEqual([onStart, onEnd]);
  });
});

describe("mentionsInvoice", () => {
  it("vindt de ogm, ongeacht de opmaak", () => {
    const inv = { documentNumber: "x", ogm: "123456789012" };
    expect(mentionsInvoice("BETALING +++123/4567/89012+++", inv)).toBe("ogm");
    expect(mentionsInvoice("ref 1234 5678 9012", inv)).toBe("ogm");
    expect(mentionsInvoice("ref 1234 5678 9013", inv)).toBeNull();
  });

  it("vindt het documentnummer als heel woord, ook met andere opmaak", () => {
    expect(mentionsInvoice("Factuur 2026-0123 dank", { documentNumber: "2026-0123", ogm: null })).toBe("documentNumber");
    expect(mentionsInvoice("FACT 2026/123", { documentNumber: "2026-0123", ogm: null })).toBe("documentNumber");
    expect(mentionsInvoice("fact20260123", { documentNumber: "2026-0123", ogm: null })).toBeNull();
    expect(mentionsInvoice("fact 20260123", { documentNumber: "2026-0123", ogm: null })).toBe("documentNumber");
    expect(mentionsInvoice("factuur 260145", { documentNumber: "260145", ogm: null })).toBe("documentNumber");
  });

  it("verkorte reeks: 250936-37-38 vermeldt drie facturen", () => {
    const desc = "Faktuur 250936-37-38 dank";
    for (const nr of ["250936", "250937", "250938"]) {
      expect(mentionsInvoice(desc, { documentNumber: nr, ogm: null })).toBe("documentNumber");
    }
    expect(mentionsInvoice(desc, { documentNumber: "250939", ogm: null })).toBeNull();
    expect(mentionsInvoice("fact 250936/7 & 250940", { documentNumber: "250937", ogm: null })).toBe("documentNumber");
  });

  it("verkorte reeks: niet na een kort getal, niet bij een lang vervolg", () => {
    expect(expandReferenceRanges("2026-03-04")).toBe("2026-03-04"); // datum: basis te kort
    expect(expandReferenceRanges("ref 250936-3712")).toBe("ref 250936-3712"); // vervolg te lang
    expect(expandReferenceRanges("+++123/4567/89012+++")).toBe("+++123/4567/89012+++");
  });

  it("geen toevallige treffers", () => {
    expect(mentionsInvoice("factuur 2601450", { documentNumber: "260145", ogm: null })).toBeNull(); // deel van een groter getal
    expect(mentionsInvoice("factuur 123", { documentNumber: "123", ogm: null })).toBeNull(); // te kort
    expect(mentionsInvoice(null, { documentNumber: "260145", ogm: "123456789012" })).toBeNull();
  });
});

describe("scoreMatch", () => {
  const payDate = new Date("2026-10-15T00:00:00Z");

  it("1 betaling ↔ 1 factuur, exact, uniek, recent = 80 (highThreshold)", () => {
    const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -1210 });
    const inv = item({ signedCents: 1210, documentDate: new Date("2026-09-20T00:00:00Z") });
    const s = scoreMatch({ payments: [pay], invoices: [inv], alternatives: 0 }, maxDiff)!;
    expect(s.differenceCents).toBe(0);
    expect(s.score).toBe(POINTS.exactAmount + POINTS.unique + POINTS.recent);
    expect(describeScore(s.details)).toBe("bedrag sluit exact, enige mogelijke combinatie, factuurdatum kort voor de betaling");
  });

  it("referentie in de omschrijving telt mee, begrensd op 100", () => {
    const inv = item({ signedCents: 1210, documentNumber: "260777", documentDate: new Date("2026-09-20T00:00:00Z") });
    const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -1210, description: "fact 260777" });
    expect(scoreMatch({ payments: [pay], invoices: [inv], alternatives: 0 }, maxDiff)!.score).toBe(100);
  });

  it("klein verschil: glijdende schaal tussen exactAmount en smallDifference", () => {
    const points = (payCents: number) => {
      const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -payCents });
      const inv = item({ signedCents: 1210, documentDate: new Date("2026-09-20T00:00:00Z") });
      return scoreMatch({ payments: [pay], invoices: [inv], alternatives: 0 }, maxDiff)!.details[0];
    };
    expect(points(1209)).toEqual({ criterion: "smallDifference", points: 50 }); // 1 cent: afronding
    expect(points(1162)).toEqual({ criterion: "smallDifference", points: 38 }); // 48 cent
    expect(points(1110)).toEqual({ criterion: "smallDifference", points: POINTS.smallDifference }); // = max
  });

  it("verschil boven de drempel = geen kandidaat", () => {
    const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -1000 });
    const inv = item({ signedCents: 1101 });
    expect(scoreMatch({ payments: [pay], invoices: [inv], alternatives: 0 }, maxDiff)).toBeNull();
  });

  it("niet uniek en oude factuur: lage score", () => {
    const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -450 });
    const inv = item({ signedCents: 450, documentDate: new Date("2026-01-10T00:00:00Z") });
    expect(scoreMatch({ payments: [pay], invoices: [inv], alternatives: 1 }, maxDiff)!.score).toBe(POINTS.exactAmount);
  });

  it("factuur + creditnota tegen één betaling, met aftrek voor de extra post", () => {
    const pay = item({ documentType: "Payment", documentDate: payDate, signedCents: -1000 });
    const inv = item({ signedCents: 1200, documentDate: new Date("2026-09-01T00:00:00Z") });
    const cn = item({ documentType: "CreditNote", signedCents: -200, documentDate: new Date("2026-09-05T00:00:00Z") });
    const s = scoreMatch({ payments: [pay], invoices: [inv, cn], alternatives: 0 }, maxDiff)!;
    expect(s.differenceCents).toBe(0);
    expect(s.score).toBe(POINTS.exactAmount + POINTS.unique + POINTS.recent + POINTS.perExtraItem);
  });
});
