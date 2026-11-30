import { describe, expect, it } from "vitest";
import { fingerprint } from "./fingerprint";

describe("fingerprint", () => {
  it("vaste waarde: een wijziging aan de formule moet bewust zijn (zie VERSION)", () => {
    expect(fingerprint("openPayments", 1, ["src-a", "src-b"]))
      .toBe("54c17a9c808e3cf75218c46b768ccd6b1b98c201b63303655adb40e355db4a06");
  });

  it("volgorde van de posten maakt niet uit", () => {
    expect(fingerprint("openPayments", 1, ["src-b", "src-a"])).toBe(fingerprint("openPayments", 1, ["src-a", "src-b"]));
  });

  it("andere regel, ander dossier of andere posten = ander voorstel", () => {
    const base = fingerprint("openPayments", 1, ["src-a", "src-b"]);
    expect(fingerprint("suspenseAccount", 1, ["src-a", "src-b"])).not.toBe(base);
    expect(fingerprint("openPayments", 2, ["src-a", "src-b"])).not.toBe(base);
    expect(fingerprint("openPayments", 1, ["src-a", "src-b", "src-c"])).not.toBe(base);
  });

  it("weigert lege of dubbele posten", () => {
    expect(() => fingerprint("openPayments", 1, [])).toThrow("zonder posten");
    expect(() => fingerprint("openPayments", 1, ["src-a", "src-a"])).toThrow("dubbele post");
  });
});
