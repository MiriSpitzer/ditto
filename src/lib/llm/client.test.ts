import { APIConnectionError } from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { DoubtCase } from "@/src/lib/matching/doubt-cases";
import type { CallLogRow } from "./cache";
import {
  MODEL,
  classifyError,
  costMicroUsd,
  createResolver,
  resolveAll,
  type ApiResult,
  type CallApi,
  type CaseRequest,
  type ResolverDeps,
} from "./client";
import type { CaseInput } from "./resolve-match";

// Verzonnen gevallen: enkel wat de resolver gebruikt.
function req(dossierId: number, caseKey: string): CaseRequest {
  const c = { rule: "openPayments", caseKey, candidates: [{ label: "A" }] } as unknown as DoubtCase;
  const input = { regel: "x", anker: { caseKey }, kandidaten: [] } as unknown as CaseInput;
  return { dossierId, case: c, input };
}
const usage = { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 };
const ok: ApiResult = { kind: "ok", answer: { choice: "A", confidence: "high", reason: "r" }, servedModel: MODEL, usage };
const apiError = (status: number, message: string, error: unknown = {}) =>
  Object.assign(new Error(message), { status, error });

function setup(over: Partial<ResolverDeps> & { api?: (n: number) => Promise<ApiResult> } = {}) {
  const logged: CallLogRow[] = [];
  let calls = 0;
  const callApi: CallApi = async () => (over.api ? over.api(++calls) : (++calls, ok));
  const resolver = createResolver({
    callApi,
    lookup: async () => null,
    log: async (row) => logged.push(row),
    maxMicroUsd: 1_000_000,
    ...over,
  });
  return { resolver, logged, calls: () => calls };
}

describe("costMicroUsd", () => {
  it("Opus 5.5: $4 in, $20 uit, $0,20 cache lezen, $5 cache schrijven per miljoen tokens", () => {
    expect(costMicroUsd(MODEL, { input: 1000, output: 500, cacheRead: 100, cacheWrite: 10 })).toBe(4000 + 10000 + 20 + 50);
  });
  it("onbekend model (fallback): prijzen van het gevraagde model", () => {
    expect(costMicroUsd("ander-model", usage)).toBe(costMicroUsd(MODEL, usage));
  });
});

describe("classifyError", () => {
  it("limiet of tegoed op", () => {
    expect(classifyError(apiError(400, "You have reached your specified API usage limits"))).toBe("limit");
    expect(classifyError(apiError(429, "429", { error: { type: "enforced_spend_limit_reached" } }))).toBe("limit");
    expect(classifyError(apiError(400, "Your credit balance is too low"))).toBe("limit");
  });
  it("key of model fout", () => {
    expect(classifyError(apiError(401, "invalid x-api-key"))).toBe("config");
    expect(classifyError(apiError(404, "model not found"))).toBe("config");
  });
  it("tijdelijk: rate limit, overbelast, serverfout, netwerk", () => {
    expect(classifyError(apiError(429, "rate limited"))).toBe("transient");
    expect(classifyError(apiError(529, "overloaded"))).toBe("transient");
    expect(classifyError(apiError(500, "internal"))).toBe("transient");
    expect(classifyError(new APIConnectionError({ message: "socket hang up" }))).toBe("transient");
  });
  it("de rest", () => {
    expect(classifyError(apiError(400, "invalid request"))).toBe("other");
    expect(classifyError(new Error("bug"))).toBe("other");
  });
});

describe("createResolver", () => {
  it("antwoord: gelogd met tokens en kost, en opgeteld in de samenvatting", async () => {
    const { resolver, logged } = setup();
    const out = await resolver.resolve(req(1, "a"));
    expect(out).toMatchObject({ status: "answered", cached: false, llmCallId: 1 });
    expect(logged[0]).toMatchObject({ status: "ok", dossierId: 1, caseKey: "a", inputTokens: 1000, costMicroUsd: 14000 });
    expect(resolver.summary()).toMatchObject({ calls: 1, answered: 1, costMicroUsd: 14000, stopped: null });
  });

  it("cache: geen call, telt niet mee", async () => {
    const answer = { choice: null, confidence: "low" as const, reason: "r" };
    const { resolver, calls } = setup({ lookup: async () => ({ llmCallId: 7, answer }) });
    expect(await resolver.resolve(req(1, "a"))).toEqual({ status: "answered", answer, llmCallId: 7, cached: true });
    expect(calls()).toBe(0);
    expect(resolver.summary()).toMatchObject({ cacheHits: 1, calls: 0, costMicroUsd: 0 });
  });

  it("geen API-key: alles overgeslagen", async () => {
    const { resolver } = setup({ callApi: null });
    expect(await resolver.resolve(req(1, "a"))).toEqual({ status: "skipped", reason: "notConfigured" });
    expect(resolver.summary().message).toMatch(/niet geconfigureerd/);
  });

  it("budget: stopt zodra de kost de grens bereikt", async () => {
    const { resolver, calls } = setup({ maxMicroUsd: 20_000 }); // 14.000 per call
    await resolver.resolve(req(1, "a"));
    await resolver.resolve(req(1, "b"));
    expect(await resolver.resolve(req(1, "c"))).toEqual({ status: "skipped", reason: "budget" });
    expect(calls()).toBe(2);
  });

  it("limiet bereikt: meteen stoppen, ook voor volgende gevallen", async () => {
    const { resolver, calls, logged } = setup({
      api: async () => { throw apiError(400, "You have reached your specified API usage limits"); },
    });
    expect((await resolver.resolve(req(1, "a"))).status).toBe("failed");
    expect(await resolver.resolve(req(1, "b"))).toEqual({ status: "skipped", reason: "limit" });
    expect(calls()).toBe(1);
    expect(logged[0]).toMatchObject({ status: "error" });
  });

  it("drie tijdelijke fouten na elkaar: onbeschikbaar; een geslaagde call zet de teller terug", async () => {
    const results = ["fail", "fail", "ok", "fail", "fail", "fail"];
    const { resolver, calls } = setup({
      api: async (n) => { if (results[n - 1] === "fail") throw apiError(529, "overloaded"); return ok; },
    });
    for (const k of ["a", "b", "c", "d", "e", "f"]) await resolver.resolve(req(1, k));
    expect(await resolver.resolve(req(1, "g"))).toEqual({ status: "skipped", reason: "unavailable" });
    expect(calls()).toBe(6);
  });

  it("reden met labels of interne termen: ongeldig, gelogd met het antwoord, Claude stopt niet", async () => {
    const badReason: ApiResult = { ...ok, answer: { choice: "A", confidence: "high", reason: "Kandidaat B is identiek aan A." } } as ApiResult;
    const { resolver, logged } = setup({ api: async (n) => (n === 1 ? badReason : ok) });
    expect(await resolver.resolve(req(1, "a"))).toMatchObject({ status: "failed", error: "reden niet bruikbaar: kandidaat" });
    expect(logged[0]).toMatchObject({ status: "invalid", output: { choice: "A" } });
    expect((await resolver.resolve(req(1, "b"))).status).toBe("answered");
  });

  it("weigering: mislukt voor dat geval, maar Claude stopt niet", async () => {
    const refusal: ApiResult = { kind: "refusal", error: "geweigerd", servedModel: MODEL, usage };
    const { resolver, logged } = setup({ api: async (n) => (n === 1 ? refusal : ok) });
    expect((await resolver.resolve(req(1, "a"))).status).toBe("failed");
    expect((await resolver.resolve(req(1, "b"))).status).toBe("answered");
    expect(logged.map((l) => l.status)).toEqual(["refusal", "ok"]);
  });
});

describe("resolveAll", () => {
  it("om beurten per dossier, binnen een dossier op caseKey; resultaat in de volgorde van de invoer", async () => {
    const { resolver } = setup();
    const seen: string[] = [];
    const tracked = { ...resolver, resolve: async (r: CaseRequest) => { seen.push(`${r.dossierId}:${r.case.caseKey}`); return resolver.resolve(r); } };
    const out = await resolveAll(tracked, [[req(1, "c"), req(1, "a"), req(1, "b")], [req(2, "z")]]);
    expect(seen).toEqual(["1:a", "2:z", "1:b", "1:c"]);
    expect(out.map((d) => d.length)).toEqual([3, 1]);
    expect(out[0].every((o) => o.status === "answered")).toBe(true);
  });
});
