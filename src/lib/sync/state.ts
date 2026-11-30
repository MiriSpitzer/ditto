// src/lib/sync/state.ts
// Per dossier en entiteit: vanaf wanneer de volgende sync moet ophalen (ModifiedSince), en of
// het tijd is voor een volledige sync. Open posten en administrations hebben geen cursor:
// die worden altijd volledig opgehaald.

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { syncState, type SyncEntity } from "@/db/schema";

/** Het dossier waarvoor een entiteit gesynct wordt: eigen id + admId voor de API. */
export type DossierRef = { id: number; sourceId: string };

/** Marge tegen klokverschil met Adsolut. Dubbel ophalen is onschuldig (upsert), missen niet. */
const OVERLAP_MS = 5 * 60_000;

export type SyncPlan = {
  /** ModifiedSince voor de API, of `undefined` bij een volledige sync. */
  modifiedSince: Date | undefined;
  /** Volledig: eerste keer, na een reset, of omdat `fullEveryMs` verstreken is. */
  full: boolean;
};

/**
 * Incrementeel of volledig?
 * - Geen cursor (eerste keer of na reset) → volledig.
 * - `fullEveryMs` opgegeven en de laatste volledige sync is minstens zo lang geleden → volledig
 *   (vangt verwijderingen in Adsolut op, die ModifiedSince niet toont).
 * - Anders incrementeel vanaf de cursor min OVERLAP_MS.
 */
export async function syncPlan(
  dossierId: number,
  entity: SyncEntity,
  fullEveryMs?: number,
  now: Date = new Date(),
): Promise<SyncPlan> {
  const [row] = await db
    .select({ modifiedSince: syncState.modifiedSince, lastFullSyncAt: syncState.lastFullSyncAt })
    .from(syncState)
    .where(and(eq(syncState.dossierId, dossierId), eq(syncState.entity, entity)));

  const fullDue = fullEveryMs !== undefined &&
    (!row?.lastFullSyncAt || now.getTime() - row.lastFullSyncAt.getTime() >= fullEveryMs);
  if (!row?.modifiedSince || fullDue) return { modifiedSince: undefined, full: true };
  return { modifiedSince: new Date(row.modifiedSince.getTime() - OVERLAP_MS), full: false };
}

/**
 * Enkel aanroepen als de entiteit volledig gelukt is: het startmoment van de sync wordt de nieuwe
 * cursor, en bij een volledige sync ook `lastFullSyncAt`.
 */
export async function markSynced(dossierId: number, entity: SyncEntity, startedAt: Date, full: boolean): Promise<void> {
  const set = {
    modifiedSince: startedAt,
    updatedAt: new Date(),
    ...(full ? { lastFullSyncAt: startedAt } : {}),
  };
  await db
    .insert(syncState)
    .values({ dossierId, entity, ...set })
    .onConflictDoUpdate({ target: [syncState.dossierId, syncState.entity], set });
}
