// Verzonnen testdata (harde regel 9): geen echte dossiers, partijen of bedragen.
import { beforeEach, describe, expect, it } from "vitest";
import type { BankLine, MatchItem, MatchSettings } from "./candidates";
import { matchSuspenseAccount } from "./suspense-account";
import { triage } from "./triage";

const settings: MatchSettings = { daysBefore: 365, daysAfter: 30, maxDifferenceCents: 100, highThreshold: 80, lowThreshold: 40 };
const day = (d: string) => new Date(`${d}T00:00:00Z`);

let nextId = 1;
beforeEach(() => {
  nextId = 1;
});

/** Open post met teken: klantfactuur = debet (+), leveranciersfactuur = credit (−). */
function item(partyKind: "customer" | "supplier", party: string, signedCents: number, over: Partial<MatchItem> = {}): MatchItem {
  const id = nextId++;
  return {
    id,
    sourceId: `src-${id}`,
    identifier: `2026_X_${id}_0`,
    partyKind,
    partySourceId: party,
    documentType: "Invoice",
    documentNumber: String(260000 + id),
    documentDate: day("2026-03-01"),
    ogm: null,
    description: null,
    signedCents,
    ...over,
  };
}

/** Banklijn op 499: ontvangst = credit (−), uitgave = debet (+). */
function line(signedCents: number, description: string | null, over: Partial<BankLine> = {}): BankLine {
  return {
    lineKey: `tx-${nextId++}#L499#-#x#${signedCents}#h#1`,
    journalCode: "BNK",
    documentNumber: "80",
    documentDate: day("2026-03-15"),
    ledgerNumber: "499000",
    description,
    signedCents,
    ...over,
  };
}

const names = {
  customer: new Map([["jansen", "Jansen & Zonen BV"], ["peeters", "Peeters NV"]]),
  supplier: new Map([["drukkerij", "Drukkerij Verhoeven BVBA"]]),
};

describe("matchSuspenseAccount", () => {
  it("ontvangst op 499 ↔ open klantfactuur met naam: voorstel om om te boeken naar de klant", () => {
    const f = item("customer", "jansen", 121000);
    const l = line(-121000, "OVERSCHRIJVING JANSEN EN ZONEN");
    const { groups } = matchSuspenseAccount([l], [f], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].rule).toBe("suspenseAccount");
    expect(groups[0].partyKind).toBe("customer");
    expect(triage(groups[0], settings)).toBe("proposal");
    expect(groups[0].instruction).toBe(
      `Boek de banklijn van uittreksel BNK 80 (15/03/2026, € 1.210,00, nu op rekening 499000) om naar deze klant ` +
      `en punt af met factuur ${f.identifier} (01/03/2026, € 1.210,00).`,
    );
  });

  it("uitgave op 499 ↔ open leveranciersfactuur met factuurnummer in de tekst", () => {
    const f = item("supplier", "drukkerij", -45000, { documentNumber: "226-006" });
    const { groups } = matchSuspenseAccount([line(45000, "factuur 226-006")], [f], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].partyKind).toBe("supplier");
    expect(groups[0].requiresReview).toBe(false);
    expect(groups[0].instruction).toContain("om naar deze leverancier");
  });

  it("een ontvangst past niet bij een leveranciersfactuur, een uitgave niet bij een klantfactuur", () => {
    expect(matchSuspenseAccount([line(-45000, "DRUKKERIJ VERHOEVEN")], [item("supplier", "drukkerij", -45000)], names, settings).groups)
      .toHaveLength(0);
    expect(matchSuspenseAccount([line(121000, "JANSEN")], [item("customer", "jansen", 121000)], names, settings).groups)
      .toHaveLength(0);
  });

  it("terugbetaling aan een klant: uitgave op 499 ↔ creditnota van die klant", () => {
    const cn = item("customer", "peeters", -5000, { documentType: "CreditNote" });
    const { groups } = matchSuspenseAccount([line(5000, "TERUGBETALING PEETERS")], [cn], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].instruction).toContain("creditnota");
  });

  it("enkel lijnen op 499, alle 499-rekeningen", () => {
    const f = item("customer", "jansen", 121000);
    expect(matchSuspenseAccount([line(-121000, "JANSEN", { ledgerNumber: "604000" })], [f], names, settings).groups)
      .toHaveLength(0);
    expect(matchSuspenseAccount([line(-121000, "JANSEN", { ledgerNumber: "499010" })], [f], names, settings).groups)
      .toHaveLength(1);
  });

  it("klant en leverancier met dezelfde naam in de tekst: het teken beslist", () => {
    const cust = item("customer", "jansen", 30000);
    const supp = item("supplier", "jansen", -30000); // zelfde id, andere soort
    const { groups } = matchSuspenseAccount([line(-30000, "JANSEN")], [cust, supp], names, settings);
    expect(groups).toHaveLength(1);
    expect(groups[0].partyKind).toBe("customer");
  });

  it("exact bedrag zonder naam of referentie: hoogstens twijfel; verschil zonder naam: geen groep", () => {
    const f = item("customer", "peeters", 20000);
    const exact = matchSuspenseAccount([line(-20000, "STORTING")], [f], names, settings).groups;
    expect(exact).toHaveLength(1);
    expect(triage(exact[0], settings)).toBe("doubt");
    expect(matchSuspenseAccount([line(-20050, "STORTING")], [f], names, settings).groups).toHaveLength(0);
  });

  it("geen kandidaat: geen voorstel (geen vraag aan de klant)", () => {
    expect(matchSuspenseAccount([line(-25000, "factuur 226-006")], [], names, settings).groups).toHaveLength(0);
  });
});
