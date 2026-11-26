// src/lib/sync/state.ts
// Per dossier en entiteit: vanaf wanneer de volgende sync moet ophalen (ModifiedSince).
// Open posten en administrations hebben geen cursor: die worden altijd volledig opgehaald.

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { syncState, type SyncEntity } from "@/db/schema";

/** Het dossier waarvoor een entiteit gesynct wordt: eigen id + admId voor de API. */
export type DossierRef = { id: number; sourceId: string };

/** Marge tegen klokverschil met Adsolut. Dubbel ophalen is onschuldig (upsert), missen niet. */
const OVERLAP_MS = 5 * 60_000;

/** ModifiedSince voor de volgende call, of `undefined` = alles ophalen (eerste keer of na reset). */
export async function modifiedSinceFor(dossierId: number, entity: SyncEntity): Promise<Date | undefined> {
  const [row] = await db
    .select({ modifiedSince: syncState.modifiedSince })
    .from(syncState)
    .where(and(eq(syncState.dossierId, dossierId), eq(syncState.entity, entity)));
  return row?.modifiedSince ? new Date(row.modifiedSince.getTime() - OVERLAP_MS) : undefined;
}

/** Enkel aanroepen als de entiteit volledig gelukt is: het startmoment van de sync wordt de nieuwe cursor. */
export async function markSynced(dossierId: number, entity: SyncEntity, startedAt: Date): Promise<void> {
  await db
    .insert(syncState)
    .values({ dossierId, entity, modifiedSince: startedAt, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [syncState.dossierId, syncState.entity],
      set: { modifiedSince: startedAt, updatedAt: new Date() },
    });
}
