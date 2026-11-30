// src/lib/sync/dossiers.ts
// administrations → dossiers. Altijd volledig (het endpoint kent geen ModifiedSince en is klein).
// De sync beheert enkel `name` en `syncedAt`; `responsibleId` en `syncEnabled` zijn van Ditto en
// worden nooit overschreven. Een dossier dat uit Adsolut verdwijnt, wordt niet verwijderd
// (cascade zou alle gesyncte data en feedback wissen).

import { inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { dossiers } from "@/db/schema";
import { get } from "@/src/lib/adsolut/client";
import { administrations } from "@/src/lib/adsolut/schemas";

export type DossierSyncResult = {
  total: number;
  /** Id's van de dossiers die nieuw zijn in deze run: nog niet toegewezen en niet geactiveerd.
   *  Enkel id's, geen namen: dit rapport komt in `runs.report`. */
  created: number[];
};

export async function syncDossiers(): Promise<DossierSyncResult> {
  const adms = await get("/adm/v1/administrations", administrations);
  if (adms.length === 0) return { total: 0, created: [] };

  const now = new Date();
  const rows = adms.map((a) => ({
    sourceId: a.id,
    // Geen naam in Adsolut → het admId tonen, nooit een verzonnen naam.
    name: a.displayName?.trim() || a.name?.trim() || a.id,
    syncedAt: now,
  }));

  const existing = await db
    .select({ sourceId: dossiers.sourceId })
    .from(dossiers)
    .where(inArray(dossiers.sourceId, rows.map((r) => r.sourceId)));
  const known = new Set(existing.map((e) => e.sourceId));

  const saved = await db
    .insert(dossiers)
    .values(rows) // nieuw: syncEnabled = false, responsibleId = null (defaults)
    .onConflictDoUpdate({
      target: dossiers.sourceId,
      set: { name: sql`excluded."name"`, syncedAt: sql`excluded."syncedAt"` },
    })
    .returning({ id: dossiers.id, sourceId: dossiers.sourceId });

  return {
    total: saved.length,
    created: saved.filter((d) => !known.has(d.sourceId)).map((d) => d.id),
  };
}
