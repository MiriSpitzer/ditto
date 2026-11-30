// src/lib/sync/util.ts
// Kleine hulpfuncties die elke sync gebruikt.

import { sql } from "drizzle-orm";

/** Zelfde id twee keer (pagina's verschuiven als er tijdens het ophalen iets wijzigt): de recentste wint. */
export function latestById<T extends { id: string; lastModified: Date }>(items: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    const prev = byId.get(item.id);
    if (!prev || item.lastModified >= prev.lastModified) byId.set(item.id, item);
  }
  return [...byId.values()];
}

/** Opdelen in blokken: Postgres aanvaardt maximaal 65 535 parameters per query. */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** In een upsert: de nieuwe waarde van een kolom (`excluded."kolom"`). */
export function excluded(column: string) {
  return sql.raw(`excluded."${column}"`);
}
