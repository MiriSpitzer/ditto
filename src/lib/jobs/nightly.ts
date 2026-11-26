// src/lib/jobs/nightly.ts
// De nachtelijke job: hier zit de echte logica. De route (api/jobs/nightly) en scripts/nightly.ts
// zijn dunne wrappers rond runNightly().
// Nu: enkel de sync. Later: matching → proposals → (periodiek) mail.
// TODO: lock zodat twee runs nooit tegelijk lopen + logging in `runs` (vraagt een nieuwe tabel).

import { syncAll, type SyncReport } from "@/src/lib/sync";

export type NightlyReport = {
  startedAt: Date;
  finishedAt: Date;
  sync: SyncReport;
};

export async function runNightly(): Promise<NightlyReport> {
  const startedAt = new Date();
  const sync = await syncAll();
  return { startedAt, finishedAt: new Date(), sync };
}
