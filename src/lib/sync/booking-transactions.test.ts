// Verzonnen testdata (harde regel 9).
import { describe, expect, it } from "vitest";
import { lineKeys } from "./booking-transactions";

type Line = Parameters<typeof lineKeys>[1][number];
const line = (ledger: string, amount: number, description: string | null, lineType: "debit" | "credit" = "debit"): Line =>
  ({ generalLedger: { id: ledger }, customer: null, supplier: null, lineType, amount, description });

const bank = line("L550", 10000, null, "credit");
const zero = line("L499", 0, null);
const cost = line("L604", 8540, "COLRUYT 1234 HALLE");
const fee = line("L657", 150, "KOSTEN");

describe("lineKeys", () => {
  it("0-lijnen krijgen geen sleutel", () => {
    expect(lineKeys("tx-1", [bank, zero, cost])[1]).toBeNull();
  });

  it("sleutel hangt niet af van de positie: een lijn ervoor toevoegen of verwijderen verandert niets", () => {
    const before = lineKeys("tx-1", [bank, zero, cost]);
    const after = lineKeys("tx-1", [bank, fee, cost]); // 0-lijn weg, kostenlijn erbij
    expect(after[2]).toBe(before[2]);
    expect(lineKeys("tx-1", [cost])[0]).toBe(before[2]);
  });

  it("omboeken, ander bedrag of andere tekst = andere sleutel", () => {
    const [k] = lineKeys("tx-1", [cost]);
    expect(lineKeys("tx-1", [{ ...cost, generalLedger: { id: "L440" } }])[0]).not.toBe(k);
    expect(lineKeys("tx-1", [{ ...cost, amount: 8541 }])[0]).not.toBe(k);
    expect(lineKeys("tx-1", [{ ...cost, description: "DELHAIZE" }])[0]).not.toBe(k);
    expect(lineKeys("tx-1", [{ ...cost, lineType: "credit" }])[0]).not.toBe(k);
    expect(lineKeys("tx-2", [cost])[0]).not.toBe(k);
  });

  it("extra witruimte in de omschrijving maakt geen nieuwe lijn", () => {
    expect(lineKeys("tx-1", [{ ...cost, description: "  COLRUYT   1234 HALLE " }])[0]).toBe(lineKeys("tx-1", [cost])[0]);
  });

  it("twee klanten met hetzelfde bedrag zonder omschrijving: elk een eigen sleutel, los van de volgorde", () => {
    const a = { ...line("L400", 5000, null, "credit"), customer: { id: "klant-a" } };
    const b = { ...line("L400", 5000, null, "credit"), customer: { id: "klant-b" } };
    const [ka, kb] = lineKeys("tx-1", [a, b]);
    expect(ka).not.toBe(kb);
    expect(ka!.endsWith("#1")).toBe(true);
    expect(kb!.endsWith("#1")).toBe(true);
    expect(lineKeys("tx-1", [b])[0]).toBe(kb); // a verwijderd: b blijft dezelfde sleutel houden
  });

  it("klant en leverancier met hetzelfde id zijn verschillende partijen", () => {
    const c = { ...line("L400", 5000, null), customer: { id: "x" } };
    const s = { ...line("L400", 5000, null), supplier: { id: "x" } };
    expect(lineKeys("tx-1", [c])[0]).not.toBe(lineKeys("tx-1", [s])[0]);
  });

  it("identieke lijnen in hetzelfde uittreksel krijgen volgnummer 1 en 2", () => {
    const [a, b] = lineKeys("tx-1", [fee, fee]);
    expect(a).not.toBe(b);
    expect(a!.endsWith("#1")).toBe(true);
    expect(b!.endsWith("#2")).toBe(true);
  });
});
