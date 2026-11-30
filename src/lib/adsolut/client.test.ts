import { describe, expect, it } from "vitest";
import { RETRY_DELAYS_MS, isRetryableError, isRetryableStatus, retryDelayMs } from "./client";

describe("isRetryableError", () => {
  it("time-out en netwerkfout: opnieuw proberen", async () => {
    const timeout = await new Promise<unknown>((resolve) => {
      const signal = AbortSignal.timeout(1);
      signal.addEventListener("abort", () => resolve(signal.reason));
    });
    expect(isRetryableError(timeout)).toBe(true); // echte TimeoutError van AbortSignal.timeout
    expect(isRetryableError(new TypeError("fetch failed"))).toBe(true);
  });

  it("andere fouten niet: ongeldige JSON, mislukte login", () => {
    expect(isRetryableError(new SyntaxError("Unexpected token <"))).toBe(false);
    expect(isRetryableError(new Error("Token endpoint 400: invalid_grant"))).toBe(false);
    expect(isRetryableError(null)).toBe(false);
  });
});

describe("isRetryableStatus", () => {
  it("tijdelijke fouten wel, blijvende fouten niet", () => {
    for (const s of [429, 500, 502, 503, 504]) expect(isRetryableStatus(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 422, 501]) expect(isRetryableStatus(s)).toBe(false);
  });
});

describe("retryDelayMs", () => {
  it("1, 4 en 10 seconden, daarna opgeven", () => {
    expect([0, 1, 2, 3].map((a) => retryDelayMs(a, null))).toEqual([...RETRY_DELAYS_MS, null]);
  });

  it("volgt Retry-After als die langer is, tot maximaal 60 seconden", () => {
    expect(retryDelayMs(0, "30")).toBe(30_000);
    expect(retryDelayMs(2, "3")).toBe(10_000); // eigen wachttijd is langer
    expect(retryDelayMs(0, "3600")).toBe(60_000);
  });

  it("negeert een Retry-After die geen aantal seconden is", () => {
    expect(retryDelayMs(0, "Wed, 21 Oct 2026 07:28:00 GMT")).toBe(1_000);
    expect(retryDelayMs(0, "")).toBe(1_000);
  });

  it("geeft ook op na de laatste poging als de server meer tijd vraagt", () => {
    expect(retryDelayMs(3, "5")).toBeNull();
  });
});
