// src/lib/sync/index.ts
// syncAll(): eerst de dossierlijst, dan per geactiveerd dossier partijen en open posten.
// Een fout in één dossier houdt de andere niet tegen (bv. de dossiers die 404 "harbour source" geven).
// Dossiers één voor één: de rate limits van Adsolut zijn nog niet gekend.

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { dossiers } from "@/db/schema";
import { syncDossiers, type DossierSyncResult } from "./dossiers";
import { syncOpenItems, type OpenItemSyncResult } from "./open-items";
import { syncParties, type PartySyncResult } from "./parties";

export type DossierReport =
  | { dossierId: number; ok: true; parties: PartySyncResult; openItems: OpenItemSyncResult }
  | { dossierId: number; ok: false; error: string };

export type SyncReport = {
  dossiers: DossierSyncResult;
  results: DossierReport[];
};

export async function syncAll(): Promise<SyncReport> {
  // Faalt dit (Adsolut-server onbereikbaar, token ongeldig), dan faalt de hele run: terecht.
  const dossierResult = await syncDossiers();

  const enabled = await db
    .select({ id: dossiers.id, sourceId: dossiers.sourceId })
    .from(dossiers)
    .where(eq(dossiers.syncEnabled, true))
    .orderBy(dossiers.id);

  const results: DossierReport[] = [];
  for (const dossier of enabled) {
    try {
      const parties = await syncParties(dossier);
      const openItems = await syncOpenItems(dossier);
      results.push({ dossierId: dossier.id, ok: true, parties, openItems });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`[sync] dossier ${dossier.id} mislukt: ${error}`);
      results.push({ dossierId: dossier.id, ok: false, error });
    }
  }

  return { dossiers: dossierResult, results };
}
