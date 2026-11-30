// src/lib/sync/journals.ts
// journals → journals. Incrementeel via ModifiedSince.
// Nodig om de financiële dagboeken (bank + kas) te vinden voor de sync van de bankboekingen.

import { db } from "@/db";
import { journals } from "@/db/schema";
import { getAll } from "@/src/lib/adsolut/client";
import { journal } from "@/src/lib/adsolut/schemas";
import { markSynced, syncPlan, type DossierRef } from "./state";
import { chunks, excluded, latestById } from "./util";

/** ~10 kolommen per rij: ruim onder de Postgres-limiet. */
const CHUNK = 1000;

export type JournalSyncResult = { fetched: number; full: boolean };

export async function syncJournals(dossier: DossierRef): Promise<JournalSyncResult> {
  const startedAt = new Date();
  const plan = await syncPlan(dossier.id, "journals");
  const items = latestById(
    await getAll(`/acc/v1/adm/${dossier.sourceId}/journals`, journal, { ModifiedSince: plan.modifiedSince }),
  );

  for (const chunk of chunks(items, CHUNK)) {
    await db
      .insert(journals)
      .values(chunk.map((j) => ({
        dossierId: dossier.id,
        sourceId: j.id,
        code: j.code,
        type: j.type,
        active: j.active,
        iban: j.iban ?? null,
        ledgerSourceIds: j.generalLedgers.map((l) => l.id),
        sourceLastModified: j.lastModified,
        syncedAt: startedAt,
      })))
      .onConflictDoUpdate({
        target: [journals.dossierId, journals.sourceId],
        set: {
          code: excluded("code"),
          type: excluded("type"),
          active: excluded("active"),
          iban: excluded("iban"),
          ledgerSourceIds: excluded("ledgerSourceIds"),
          sourceLastModified: excluded("sourceLastModified"),
          syncedAt: excluded("syncedAt"),
        },
      });
  }

  await markSynced(dossier.id, "journals", startedAt, plan.full);
  return { fetched: items.length, full: plan.full };
}
