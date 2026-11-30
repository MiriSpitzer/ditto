// src/lib/sync/ledgers.ts
// ledgers (algemene rekeningen) → ledgers. Incrementeel via ModifiedSince.
// Nodig om banklijnen op klasse 6 (regel 2) en op 499 (regel 3) te herkennen aan het rekeningnummer.

import { db } from "@/db";
import { ledgers } from "@/db/schema";
import { getAll } from "@/src/lib/adsolut/client";
import { ledger } from "@/src/lib/adsolut/schemas";
import { markSynced, syncPlan, type DossierRef } from "./state";
import { chunks, excluded, latestById } from "./util";

/** 7 kolommen per rij: ruim onder de Postgres-limiet. */
const CHUNK = 1000;

export type LedgerSyncResult = { fetched: number; full: boolean };

export async function syncLedgers(dossier: DossierRef): Promise<LedgerSyncResult> {
  const startedAt = new Date();
  const plan = await syncPlan(dossier.id, "ledgers");
  const items = latestById(
    await getAll(`/acc/v1/adm/${dossier.sourceId}/ledgers`, ledger, { ModifiedSince: plan.modifiedSince }),
  );

  for (const chunk of chunks(items, CHUNK)) {
    await db
      .insert(ledgers)
      .values(chunk.map((l) => ({
        dossierId: dossier.id,
        sourceId: l.id,
        ledgerNumber: l.ledgerNumber,
        description: l.descriptionNl ?? null,
        sourceLastModified: l.lastModified,
        syncedAt: startedAt,
      })))
      .onConflictDoUpdate({
        target: [ledgers.dossierId, ledgers.sourceId],
        set: {
          ledgerNumber: excluded("ledgerNumber"),
          description: excluded("description"),
          sourceLastModified: excluded("sourceLastModified"),
          syncedAt: excluded("syncedAt"),
        },
      });
  }

  await markSynced(dossier.id, "ledgers", startedAt, plan.full);
  return { fetched: items.length, full: plan.full };
}
