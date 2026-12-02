// src/lib/jobs/nightly.ts
// De nachtelijke job: hier zit de echte logica. De route (api/jobs/nightly) en scripts/nightly.ts
// zijn dunne wrappers rond runNightly().
// Nu: sync → matching (regels 1, 2, 3) per dossier → twijfelgevallen van alle dossiers om beurten aan
// Claude → voorstellen opslaan per dossier. Later: (periodiek) mail.
// Elke run krijgt een rij in `runs`; die rij is ook de lock (zie runs_one_running in db/schema.ts).

import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import { createClaudeResolver, resolveAll, type CaseOutcome, type ClaudeSummary } from "@/src/lib/llm/client";
import { matchDossier, saveDossier, type DossierMatch, type MatchReport } from "@/src/lib/proposals";
import { syncAll, type SyncReport } from "@/src/lib/sync";

/** Een run die na zoveel tijd nog op `running` staat, is afgebroken (proces gecrasht, server herstart). */
const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export type RunTrigger = "cron" | "script" | "dashboard"; // dashboard: TIJDELIJKE sync-knop (pilot)

export type DossierMatchReport =
  | { dossierId: number; ok: true; result: MatchReport }
  | { dossierId: number; ok: false; error: string };

export type NightlyReport = {
  runId: number;
  status: "succeeded" | "partial";
  startedAt: Date;
  finishedAt: Date;
  sync: SyncReport;
  matching: DossierMatchReport[];
  claude: ClaudeSummary;
};

/** Er loopt al een run: de nieuwe start niet. */
export class RunAlreadyActiveError extends Error {
  constructor() {
    super("Er loopt al een run");
    this.name = "RunAlreadyActiveError";
  }
}

export async function runNightly(trigger: RunTrigger): Promise<NightlyReport> {
  const { runId, startedAt } = await startRun(trigger);

  try {
    const sync = await syncAll();
    const { matching, claude } = await matchDossiers(sync, runId);

    // Claude niet beschikbaar maakt de run niet "partial": de voorstellen van de code staan er.
    const ok = sync.results.every((r) => r.ok) && matching.every((m) => m.ok);
    const status = ok ? "succeeded" : "partial";
    const finishedAt = new Date();
    await db.update(runs).set({ status, finishedAt, report: { sync, matching, claude } }).where(eq(runs.id, runId));
    return { runId, status, startedAt, finishedAt, sync, matching, claude };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.update(runs).set({ status: "failed", finishedAt: new Date(), error }).where(eq(runs.id, runId));
    throw e;
  }
}

/**
 * Matching enkel voor dossiers waarvan de sync in deze run gelukt is: anders zou ze rekenen op
 * verouderde data. Hun voorstellen behouden dan hun vorige lastRunId en blijven zichtbaar.
 * Een fout in één dossier houdt de andere niet tegen. De Claude-stap houdt de run nooit tegen:
 * fouten en limieten worden in client.ts opgevangen en de gevallen blijven dan twijfel.
 */
async function matchDossiers(
  sync: SyncReport,
  runId: number,
): Promise<{ matching: DossierMatchReport[]; claude: ClaudeSummary }> {
  const reports: DossierMatchReport[] = [];
  const failed = (dossierId: number, e: unknown) => {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[matching] dossier ${dossierId} mislukt: ${error}`);
    reports.push({ dossierId, ok: false, error });
  };

  const matched: DossierMatch[] = [];
  for (const r of sync.results) {
    if (!r.ok) continue;
    try {
      matched.push(await matchDossier(r.dossierId));
    } catch (e) {
      failed(r.dossierId, e);
    }
  }

  const resolver = createClaudeResolver(runId);
  let outcomes: CaseOutcome[][];
  let claude: ClaudeSummary;
  try {
    outcomes = await resolveAll(resolver, matched.map((m) => m.requests));
    claude = resolver.summary();
  } catch (e) {
    // Onverwachte fout (bv. loggen in de database): de voorstellen van de code toch opslaan.
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[claude] Claude-stap mislukt: ${error}`);
    outcomes = matched.map((m) => m.requests.map(() => ({ status: "skipped", reason: "unavailable" }) as const));
    claude = { ...resolver.summary(), stopped: "unavailable", message: `Claude-stap mislukt: ${error}` };
  }

  for (const [i, m] of matched.entries()) {
    try {
      reports.push({ dossierId: m.dossierId, ok: true, result: await saveDossier(m, runId, outcomes[i]) });
    } catch (e) {
      failed(m.dossierId, e);
    }
  }
  return { matching: reports, claude };
}

async function startRun(trigger: RunTrigger): Promise<{ runId: number; startedAt: Date }> {
  // Eerst afgebroken runs opruimen, anders blokkeren ze de lock voor altijd.
  await db
    .update(runs)
    .set({ status: "failed", finishedAt: new Date(), error: "Afgebroken: na 6 uur nog altijd 'running'" })
    .where(and(eq(runs.status, "running"), lt(runs.startedAt, new Date(Date.now() - STALE_AFTER_MS))));

  try {
    const [row] = await db
      .insert(runs)
      .values({ status: "running", trigger })
      .returning({ id: runs.id, startedAt: runs.startedAt });
    return { runId: row.id, startedAt: row.startedAt };
  } catch (e) {
    if (isUniqueViolation(e)) throw new RunAlreadyActiveError();
    throw e;
  }
}

/** Postgres-foutcode 23505; Drizzle verpakt de pg-fout soms in `cause`. */
function isUniqueViolation(e: unknown): boolean {
  const code = (err: unknown) => (err as { code?: string } | null)?.code;
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}
