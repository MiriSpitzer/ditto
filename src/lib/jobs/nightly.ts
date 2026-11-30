// src/lib/jobs/nightly.ts
// De nachtelijke job: hier zit de echte logica. De route (api/jobs/nightly) en scripts/nightly.ts
// zijn dunne wrappers rond runNightly().
// Nu: sync → matching (regel 1) → voorstellen opslaan. Later: Claude-stap, regels 2 en 3, (periodiek) mail.
// Elke run krijgt een rij in `runs`; die rij is ook de lock (zie runs_one_running in db/schema.ts).

import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import { matchAndSave, type MatchReport } from "@/src/lib/proposals";
import { syncAll, type SyncReport } from "@/src/lib/sync";

/** Een run die na zoveel tijd nog op `running` staat, is afgebroken (proces gecrasht, server herstart). */
const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export type RunTrigger = "cron" | "script";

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
    const matching = await matchDossiers(sync, runId);

    const ok = sync.results.every((r) => r.ok) && matching.every((m) => m.ok);
    const status = ok ? "succeeded" : "partial";
    const finishedAt = new Date();
    await db.update(runs).set({ status, finishedAt, report: { sync, matching } }).where(eq(runs.id, runId));
    return { runId, status, startedAt, finishedAt, sync, matching };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.update(runs).set({ status: "failed", finishedAt: new Date(), error }).where(eq(runs.id, runId));
    throw e;
  }
}

/**
 * Matching enkel voor dossiers waarvan de sync in deze run gelukt is: anders zou ze rekenen op
 * verouderde data. Hun voorstellen behouden dan hun vorige lastRunId en blijven zichtbaar.
 * Een fout in één dossier houdt de andere niet tegen.
 */
async function matchDossiers(sync: SyncReport, runId: number): Promise<DossierMatchReport[]> {
  const reports: DossierMatchReport[] = [];
  for (const r of sync.results) {
    if (!r.ok) continue;
    try {
      reports.push({ dossierId: r.dossierId, ok: true, result: await matchAndSave(r.dossierId, runId) });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`[matching] dossier ${r.dossierId} mislukt: ${error}`);
      reports.push({ dossierId: r.dossierId, ok: false, error });
    }
  }
  return reports;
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
