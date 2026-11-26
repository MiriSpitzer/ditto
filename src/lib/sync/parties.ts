// src/lib/sync/parties.ts
// customers + suppliers → parties. Incrementeel via ModifiedSince (cursor per soort in syncState).
// Enkel id, naam en btw-nummer; adres, IBAN enz. laat het zod-schema weg.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { parties } from "@/db/schema";
import { getAll } from "@/src/lib/adsolut/client";
import { party, type Party } from "@/src/lib/adsolut/schemas";
import { markSynced, modifiedSinceFor, type DossierRef } from "./state";

/** Ruim onder de Postgres-limiet van 65 535 parameters per query (8 kolommen per rij). */
const CHUNK = 1000;

const KINDS = [
  { kind: "customer", entity: "customers", path: "customers" },
  { kind: "supplier", entity: "suppliers", path: "suppliers" },
] as const;

export type PartySyncResult = Record<"customers" | "suppliers", { fetched: number; full: boolean }>;

export async function syncParties(dossier: DossierRef): Promise<PartySyncResult> {
  const result = {} as PartySyncResult;

  for (const { kind, entity, path } of KINDS) {
    const startedAt = new Date(); // vóór het ophalen: wat tijdens de sync wijzigt, komt volgende keer mee
    const since = await modifiedSinceFor(dossier.id, entity);
    const items = await getAll(`/acc/v1/adm/${dossier.sourceId}/${path}`, party, { ModifiedSince: since });

    await upsert(dossier.id, kind, dedupe(items), startedAt);
    await markSynced(dossier.id, entity, startedAt);
    result[entity] = { fetched: items.length, full: since === undefined };
  }
  return result;
}

/** Zelfde id twee keer (pagina's verschuiven als er tijdens het ophalen iets wijzigt): de recentste wint. */
function dedupe(items: Party[]): Party[] {
  const byId = new Map<string, Party>();
  for (const p of items) {
    const prev = byId.get(p.id);
    if (!prev || p.lastModified >= prev.lastModified) byId.set(p.id, p);
  }
  return [...byId.values()];
}

async function upsert(dossierId: number, kind: "customer" | "supplier", items: Party[], syncedAt: Date) {
  for (let i = 0; i < items.length; i += CHUNK) {
    await db
      .insert(parties)
      .values(
        items.slice(i, i + CHUNK).map((p) => ({
          dossierId,
          kind,
          sourceId: p.id,
          name: p.name,
          vatNumber: p.vatNumber ?? null,
          sourceLastModified: p.lastModified,
          syncedAt,
        })),
      )
      .onConflictDoUpdate({
        target: [parties.dossierId, parties.kind, parties.sourceId],
        set: {
          name: sql`excluded."name"`,
          vatNumber: sql`excluded."vatNumber"`,
          sourceLastModified: sql`excluded."sourceLastModified"`,
          syncedAt: sql`excluded."syncedAt"`,
        },
      });
  }
}
