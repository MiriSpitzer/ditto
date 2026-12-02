import { describe, expect, it } from "vitest";
import {
  badges,
  describeProposal,
  formatBookingRef,
  reasonChips,
  sortForDossier,
  type ViewItem,
  type ViewProposal,
} from "./describe";

// Verzonnen testdata.
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
const payment = (over: Partial<ViewItem> = {}): ViewItem => ({
  identifier: "2026_FIN_10_8", documentType: "Payment", documentNumber: "10", documentDate: d("2026-01-13"),
  ogm: null, description: "BETALING FACT 20260008", signedCents: -15192, ...over,
});
const invoice = (over: Partial<ViewItem> = {}): ViewItem => ({
  identifier: "2026_VF_20260008_0", documentType: "Invoice", documentNumber: "20260008", documentDate: d("2026-01-03"),
  ogm: null, description: null, signedCents: 15192, ...over,
});
function proposal(over: Partial<ViewProposal> = {}): ViewProposal {
  return {
    fingerprint: "fp-1", rule: "openPayments", kind: "proposal", decidedBy: "code",
    partyKind: "customer", partyName: "Voorbeeld BV", score: 90, differenceCents: 0,
    scoreDetails: [{ criterion: "exactAmount", points: 50 }, { criterion: "referenceAll", points: 30 }],
    payments: [payment()], invoices: [invoice()], bankLine: null, claude: null, ...over,
  };
}
const bank = (over: Partial<ViewProposal> = {}): ViewProposal => proposal({
  rule: "paymentInCosts", partyKind: "supplier", partyName: "Colruyt Group NV", payments: [],
  invoices: [invoice({ identifier: "2026_AF_2026045_0", documentNumber: "2026045", signedCents: -125000, documentDate: d("2026-03-01") })],
  bankLine: {
    journalCode: "BNK", documentNumber: "12", documentDate: d("2026-03-04"),
    ledgerNumber: "604000", description: "COLRUYT 1234 HALLE", signedCents: 125000,
  },
  scoreDetails: [{ criterion: "exactAmount", points: 50 }, { criterion: "nameFull", points: 30 }],
  ...over,
});

describe("formatBookingRef", () => {
  it("jaar_dagboek_stuknr_volgnr → dagboek stuknr", () => {
    expect(formatBookingRef("2026_FO001-65_164_14")).toBe("FO001-65 164");
    expect(formatBookingRef("2026_A_B_99_1")).toBe("A_B 99"); // dagboek met underscore
  });
  it("onherkenbaar: null", () => {
    expect(formatBookingRef("abc")).toBeNull();
    expect(formatBookingRef("x_VF_1_0")).toBeNull();
  });
});

describe("describeProposal: wat tegenover wat", () => {
  it("open betaling ↔ factuur: korte posten, geen zinnen", () => {
    const card = describeProposal(proposal());
    expect(card.left).toEqual([{ what: "Betaling", ref: "FIN 10", date: "13/01/2026", amount: "€ 151,92" }]);
    expect(card.right).toEqual([{ what: "Factuur", ref: "VF 20260008", date: "03/01/2026", amount: "€ 151,92" }]);
    expect(card.party).toBe("Voorbeeld BV");
    expect(card.note).toBeNull();
  });

  it("banklijn: uittreksel en huidige rekening", () => {
    const card = describeProposal(bank());
    expect(card.left).toEqual([{ what: "Banklijn", ref: "BNK 12", date: "04/03/2026", amount: "€ 1.250,00", extra: "rek. 604000" }]);
    expect(card.right[0]).toMatchObject({ what: "Factuur", ref: "AF 2026045" });
  });

  it("deelbetaling: rest open of te veel betaald", () => {
    const partial = [{ criterion: "partialPayment" as const, points: 40 }];
    expect(describeProposal(proposal({ scoreDetails: partial, differenceCents: 5192 })).note).toBe("Rest € 51,92 open");
    expect(describeProposal(proposal({ scoreDetails: partial, differenceCents: -1200 })).note).toBe("€ 12,00 te veel betaald");
  });

  it("klein verschil", () => {
    expect(describeProposal(proposal({ differenceCents: -8 })).note).toBe("Verschil € 0,08");
  });
});

describe("reasonChips", () => {
  const show = (p: ViewProposal) => reasonChips(p).map((c) => `${c.kind}:${c.text}`);

  it("zeker voorstel: kenmerken als losse labels, ✓ bij wat overeenkomt", () => {
    expect(show(proposal())).toEqual([
      "match:Zelfde bedrag", "match:Factuurnummer in omschrijving", "info:Factuur 10 dagen vóór betaling",
    ]);
  });

  it("gestructureerde mededeling", () => {
    const p = proposal({ payments: [payment({ description: "+++123/4567/89012+++" })], invoices: [invoice({ ogm: "123456789012" })] });
    expect(show(p)).toContain("match:Mededeling in omschrijving");
  });

  it("twijfel zonder Claude: wat ontbreekt achteraan", () => {
    const p = bank({
      kind: "doubt", bankLine: { ...bank().bankLine!, description: "KAARTBETALING 1234" },
      scoreDetails: [{ criterion: "exactAmount", points: 50 }],
    });
    expect(show(p)).toEqual([
      "match:Zelfde bedrag", "info:Factuur 3 dagen vóór betaling",
      "missing:Geen factuurnummer in omschrijving", "missing:Naam niet in omschrijving",
    ]);
  });

  it("zeker voorstel: wat ontbreekt niet tonen", () => {
    expect(show(bank({ bankLine: { ...bank().bankLine!, description: "KAARTBETALING" } })).some((c) => c.startsWith("missing"))).toBe(false);
  });

  it("suggestie (medium) of voorstel van Claude: de reden van Claude, gesplitst op ·", () => {
    const claude = { choice: "A", confidence: "medium" as const, reason: "Huur 03/2026 in omschrijving · bedrag sluit exact" };
    expect(show(proposal({ kind: "doubt", claude }))).toEqual(["info:Huur 03/2026 in omschrijving", "info:Bedrag sluit exact"]);
    expect(show(proposal({ decidedBy: "claude", claude: { ...claude, confidence: "high" } }))).toHaveLength(2);
  });

  it("Claude met low: geen suggestie, de reden uit code", () => {
    const claude = { choice: "A", confidence: "low" as const, reason: "Naam wijkt af" };
    expect(show(proposal({ kind: "doubt", claude }))[0]).toBe("match:Zelfde bedrag");
  });

  it("geen interne termen", () => {
    for (const p of [proposal(), bank(), bank({ kind: "doubt" })]) {
      const card = describeProposal(p);
      const text = JSON.stringify([card.label, card.left, card.right, card.note, card.reasons]);
      expect(text).not.toMatch(/regel\s*\d|score|openPayments|paymentInCosts|suspenseAccount|sourceId|fingerprint/i);
    }
  });
});

describe("badges", () => {
  it("twijfel, deelbetaling, via Claude, suggestie Claude", () => {
    expect(badges(proposal())).toEqual([]);
    expect(badges(proposal({ kind: "doubt", claude: { choice: "B", confidence: "medium", reason: "r" } }))).toEqual(["twijfel", "suggestie Claude"]);
    expect(badges(proposal({ kind: "doubt", claude: { choice: "B", confidence: "low", reason: "r" } }))).toEqual(["twijfel"]);
    expect(badges(proposal({ decidedBy: "claude", scoreDetails: [{ criterion: "partialPayment", points: 40 }] })))
      .toEqual(["deelbetaling", "via Claude"]);
    expect(badges(proposal({ kind: "doubt", claude: null }))).toEqual(["twijfel"]);
  });
});

describe("sortForDossier", () => {
  it("eerst zeker (score, dan nieuwste betaling), dan twijfel (score)", () => {
    const list = [
      proposal({ fingerprint: "doubt-60", kind: "doubt", score: 60 }),
      proposal({ fingerprint: "prop-90-old", score: 90, payments: [payment({ documentDate: d("2026-01-01") })] }),
      proposal({ fingerprint: "doubt-70", kind: "doubt", score: 70 }),
      proposal({ fingerprint: "prop-90-new", score: 90, payments: [payment({ documentDate: d("2026-02-01") })] }),
      proposal({ fingerprint: "prop-95", score: 95 }),
    ];
    expect(sortForDossier(list).map((p) => p.fingerprint)).toEqual(["prop-95", "prop-90-new", "prop-90-old", "doubt-70", "doubt-60"]);
  });
});
