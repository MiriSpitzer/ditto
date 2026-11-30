// src/lib/sync/index.ts
// syncAll(): eerst de dossierlijst, dan per geactiveerd dossier:
//   partijen → dagboeken → rekeningen → open posten → bankboekingen (dagboeken moeten ervoor).
// Een fout in één dossier houdt de andere niet tegen (bv. de dossiers die 404 "harbour source" geven).
// Dossiers één voor één: de rate limits van Adsolut zijn nog niet gekend.

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { dossiers } from "@/db/schema";
import { syncBookingTransactions, type BookingSyncResult } from "./booking-transactions";
import { syncDossiers, type DossierSyncResult } from "./dossiers";
import { syncJournals, type JournalSyncResult } from "./journals";
import { syncLedgers, type LedgerSyncResult } from "./ledgers";
import { syncOpenItems, type OpenItemSyncResult } from "./open-items";
import { syncParties, type PartySyncResult } from "./parties";

export type DossierReport =
  | {
      dossierId: number;
      ok: true;
      parties: PartySyncResult;
      journals: JournalSyncResult;
      ledgers: LedgerSyncResult;
      openItems: OpenItemSyncResult;
      bookings: BookingSyncResult;
    }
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
      const journals = await syncJournals(dossier);
      const ledgers = await syncLedgers(dossier);
      const openItems = await syncOpenItems(dossier);
      const bookings = await syncBookingTransactions(dossier);
      results.push({ dossierId: dossier.id, ok: true, parties, journals, ledgers, openItems, bookings });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`[sync] dossier ${dossier.id} mislukt: ${error}`);
      results.push({ dossierId: dossier.id, ok: false, error });
    }
  }

  return { dossiers: dossierResult, results };
}
