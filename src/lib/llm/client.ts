// src/lib/llm/client.ts
// Claude-stap, deel 3: twijfelgevallen aan Claude voorleggen, binnen budget, zonder de run te blokkeren.
//
// Per geval: eerst de cache (llmCalls); anders één call naar Opus 5.5 met structured output en
// server-side fallback; elke call wordt gelogd met tokens en geschatte kost.
// Claude stopt voor de rest van de run (de gevallen blijven twijfel, de run gaat door) bij:
//   - geen API-key of een ongeldige key (401/403/404)            → "notConfigured"
//   - bestedingslimiet of tegoed op                               → "limit"
//   - MAX_CONSECUTIVE_FAILURES mislukte gevallen na elkaar        → "unavailable"
//   - het budget van de run (CLAUDE_MAX_USD_PER_RUN) is opgebruikt → "budget"
// Tijdelijke fouten (429, 5xx, 529, netwerk) probeert de SDK zelf 2× opnieuw.
// Gevallen gaan om beurten per dossier (resolveAll), zodat een laag budget niet telkens door de
// eerste dossiers opgebruikt wordt.

import Anthropic, { APIConnectionError } from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { DoubtCase } from "@/src/lib/matching/doubt-cases";
import { cachedAnswer, inputHash, saveCall, type CallLogRow } from "./cache";
import {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  answerSchema,
  buildUserMessage,
  reasonProblems,
  type Answer,
  type CaseInput,
} from "./resolve-match";

export const MODEL = "claude-opus-5-5";
const MAX_TOKENS = 8_000; // denkwerk + antwoord
const EFFORT = "medium";
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const DEFAULT_MAX_USD_PER_RUN = 5;

/** Prijs in dollar per miljoen tokens = microdollar per token. Onbekend model (fallback): die van MODEL. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** Geschatte kost in microdollar (geheel getal). Denkwerk zit in de output-tokens. */
export function costMicroUsd(model: string, u: Usage): number {
  const p = PRICES[model] ?? PRICES[MODEL];
  return Math.round(u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite);
}

// ---------- Fouten herkennen ----------

export type FailureKind = "limit" | "config" | "transient" | "other";

const LIMIT_MARKERS = ["usage limits", "spend limit", "enforced_spend_limit_reached", "credit balance"];

/**
 * - limit: bestedingslimiet of tegoed op (400 "You have reached your specified API usage limits",
 *   429 enforced_spend_limit_reached, "credit balance is too low")
 * - config: key ongeldig, geen rechten of onbekend model (401, 403, 404)
 * - transient: overbelast, rate limit, serverfout of netwerk (na de retries van de SDK)
 * - other: de rest (bv. een 400 door een fout in onze request)
 */
export function classifyError(e: unknown): FailureKind {
  if (e instanceof APIConnectionError) return "transient";
  const err = e as { status?: number; message?: string; error?: unknown } | null;
  const text = `${err?.message ?? ""} ${JSON.stringify(err?.error ?? "")}`.toLowerCase();
  if (LIMIT_MARKERS.some((m) => text.includes(m))) return "limit";
  const status = err?.status;
  if (status === 401 || status === 403 || status === 404) return "config";
  if (status === 408 || status === 429 || (status !== undefined && status >= 500)) return "transient";
  return "other";
}

// ---------- Eén geval ----------

export type CaseRequest = { dossierId: number; case: DoubtCase; input: CaseInput };

export type StopReason = "notConfigured" | "limit" | "unavailable" | "budget";

export type CaseOutcome =
  | { status: "answered"; answer: Answer; llmCallId: number; cached: boolean }
  | { status: "failed"; llmCallId: number; error: string } // weigering, ongeldig antwoord of fout
  | { status: "skipped"; reason: StopReason };

/** Resultaat van de API: een antwoord, of een weigering of ongeldig antwoord (wel betaald). Fouten = throw. */
export type ApiResult =
  | { kind: "ok"; answer: Answer; servedModel: string; usage: Usage }
  | { kind: "refusal" | "invalid"; error: string; servedModel: string; usage: Usage; answer?: Answer };

export type CallApi = (system: string, user: string, c: DoubtCase) => Promise<ApiResult>;

export type ClaudeSummary = {
  cases: number;
  calls: number;     // echte calls (ook mislukte)
  cacheHits: number;
  answered: number;  // antwoord gekregen (uit de cache of nieuw)
  failed: number;
  skipped: number;   // niet gevraagd omdat Claude gestopt was: blijven twijfel
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicroUsd: number;
  stopped: StopReason | null;
  message: string | null; // leesbaar voor runs.report
};

const STOP_MESSAGES: Record<StopReason, string> = {
  notConfigured: "Claude niet geconfigureerd (geen of ongeldige API-key)",
  limit: "Claude niet beschikbaar: bestedingslimiet of tegoed bereikt",
  unavailable: "Claude niet beschikbaar: herhaalde fouten",
  budget: "Budget van deze run bereikt",
};

export type ResolverDeps = {
  callApi: CallApi | null; // null = geen API-key
  lookup: (hash: string) => Promise<{ llmCallId: number; answer: Answer } | null>;
  log: (row: CallLogRow) => Promise<number>;
  maxMicroUsd: number;
};

export type Resolver = {
  resolve: (req: CaseRequest) => Promise<CaseOutcome>;
  summary: () => ClaudeSummary;
};

export function createResolver(deps: ResolverDeps): Resolver {
  const s: ClaudeSummary = {
    cases: 0, calls: 0, cacheHits: 0, answered: 0, failed: 0, skipped: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0,
    stopped: deps.callApi ? null : "notConfigured", message: null,
  };
  let consecutiveFailures = 0;

  async function resolve(req: CaseRequest): Promise<CaseOutcome> {
    s.cases++;
    const user = buildUserMessage(req.input);
    const hash = inputHash({ promptVersion: PROMPT_VERSION, model: MODEL, system: SYSTEM_PROMPT, user });

    const hit = await deps.lookup(hash);
    if (hit) {
      s.cacheHits++;
      s.answered++;
      return { status: "answered", answer: hit.answer, llmCallId: hit.llmCallId, cached: true };
    }

    if (!s.stopped && s.costMicroUsd >= deps.maxMicroUsd) s.stopped = "budget";
    if (s.stopped || !deps.callApi) {
      s.skipped++;
      return { status: "skipped", reason: s.stopped ?? "notConfigured" };
    }

    const base: CallLogRow = {
      dossierId: req.dossierId,
      rule: req.case.rule,
      caseKey: req.case.caseKey,
      inputHash: hash,
      promptVersion: PROMPT_VERSION,
      model: MODEL,
      input: req.input,
      status: "error",
    };
    const started = Date.now();
    s.calls++;

    try {
      let r = await deps.callApi(SYSTEM_PROMPT, user, req.case);
      // De reden komt op het dashboard: geen labels, "kandidaat", regels of veldnamen. Anders ongeldig
      // (niet gecachet: de volgende run vraagt opnieuw; tot dan blijft het twijfel).
      if (r.kind === "ok") {
        const problems = reasonProblems(r.answer.reason);
        if (problems.length) r = { ...r, kind: "invalid", error: `reden niet bruikbaar: ${problems.join(", ")}` };
      }
      const cost = costMicroUsd(r.servedModel, r.usage);
      s.inputTokens += r.usage.input;
      s.outputTokens += r.usage.output;
      s.cacheReadTokens += r.usage.cacheRead;
      s.cacheWriteTokens += r.usage.cacheWrite;
      s.costMicroUsd += cost;
      consecutiveFailures = 0; // de API antwoordde: niet onbeschikbaar, ook niet bij een weigering

      const llmCallId = await deps.log({
        ...base,
        servedModel: r.servedModel,
        output: r.answer ?? null, // ook bij een ongeldige reden: om na te kijken
        status: r.kind,
        error: r.kind === "ok" ? null : r.error,
        inputTokens: r.usage.input,
        outputTokens: r.usage.output,
        cacheReadTokens: r.usage.cacheRead,
        cacheWriteTokens: r.usage.cacheWrite,
        costMicroUsd: cost,
        durationMs: Date.now() - started,
      });
      if (r.kind === "ok") {
        s.answered++;
        return { status: "answered", answer: r.answer, llmCallId, cached: false };
      }
      s.failed++;
      return { status: "failed", llmCallId, error: r.error };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      const llmCallId = await deps.log({ ...base, error, durationMs: Date.now() - started });
      s.failed++;
      const kind = classifyError(e);
      if (kind === "limit") s.stopped = "limit";
      else if (kind === "config") s.stopped = "notConfigured";
      else if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) s.stopped = "unavailable";
      return { status: "failed", llmCallId, error };
    }
  }

  return {
    resolve,
    summary: () => ({ ...s, message: s.stopped ? STOP_MESSAGES[s.stopped] : null }),
  };
}

// ---------- Alle dossiers ----------

/**
 * Alle gevallen, om beurten per dossier (1e geval van elk dossier, dan het 2e, …), één voor één.
 * Binnen een dossier in vaste volgorde (regel, caseKey), zodat wat vannacht niet aan de beurt kwam,
 * morgen als eerste gaat. Resultaat per dossier in dezelfde volgorde als de invoer.
 */
export async function resolveAll(resolver: Resolver, perDossier: CaseRequest[][]): Promise<CaseOutcome[][]> {
  const outcomes: CaseOutcome[][] = perDossier.map((list) => new Array<CaseOutcome>(list.length));
  const queues = perDossier.map((list) =>
    list.map((req, index) => ({ req, index }))
      .sort((a, b) => `${a.req.case.rule}|${a.req.case.caseKey}`.localeCompare(`${b.req.case.rule}|${b.req.case.caseKey}`)),
  );
  for (let round = 0; queues.some((q) => round < q.length); round++) {
    for (let d = 0; d < queues.length; d++) {
      const next = queues[d][round];
      if (next) outcomes[d][next.index] = await resolver.resolve(next.req);
    }
  }
  return outcomes;
}

// ---------- Productie ----------

function anthropicCall(client: Anthropic): CallApi {
  return async (system, user, c) => {
    const schema = answerSchema(c);
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: EFFORT, format: betaZodOutputFormat(schema) },
    });
    const usage: Usage = {
      input: res.usage.input_tokens,
      output: res.usage.output_tokens,
      cacheRead: res.usage.cache_read_input_tokens ?? 0,
      cacheWrite: res.usage.cache_creation_input_tokens ?? 0,
    };
    const servedModel = res.model;
    if (res.stop_reason === "refusal") return { kind: "refusal", error: "geweigerd (stop_reason refusal)", servedModel, usage };
    if (res.stop_reason === "max_tokens") return { kind: "invalid", error: `max_tokens (${MAX_TOKENS}) bereikt`, servedModel, usage };
    const parsed = schema.safeParse(res.parsed_output);
    if (!parsed.success) return { kind: "invalid", error: parsed.error.message, servedModel, usage };
    return { kind: "ok", answer: parsed.data, servedModel, usage };
  };
}

/** Resolver voor de nachtelijke run: key en budget uit de omgeving, cache en log in llmCalls. */
export function createClaudeResolver(runId: number | null): Resolver {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const raw = process.env.CLAUDE_MAX_USD_PER_RUN;
  let maxUsd = raw === undefined || raw === "" ? DEFAULT_MAX_USD_PER_RUN : Number(raw);
  if (!Number.isFinite(maxUsd) || maxUsd < 0) {
    console.warn(`[claude] CLAUDE_MAX_USD_PER_RUN ongeldig (${raw}): standaard $${DEFAULT_MAX_USD_PER_RUN}`);
    maxUsd = DEFAULT_MAX_USD_PER_RUN;
  }
  return createResolver({
    callApi: apiKey
      ? anthropicCall(new Anthropic({ apiKey, maxRetries: 2, timeout: REQUEST_TIMEOUT_MS }))
      : null,
    lookup: cachedAnswer,
    log: (row) => saveCall({ ...row, runId }),
    maxMicroUsd: Math.round(maxUsd * 1_000_000),
  });
}
