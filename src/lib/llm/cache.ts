// src/lib/llm/cache.ts
// Cache en log van de Claude-calls, allebei in de tabel llmCalls.
// - inputHash: sha256 van promptversie, model, vaste instructies en de vraag. Zelfde geval met dezelfde
//   data = zelfde hash = het eerdere antwoord hergebruiken, zonder nieuwe call.
// - Enkel antwoorden met status "ok" worden hergebruikt: na een weigering of fout probeert een
//   volgende run het opnieuw.

import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { llmCalls } from "@/db/schema";
import type { Answer } from "./resolve-match";

export function inputHash(parts: { promptVersion: string; model: string; system: string; user: string }): string {
  return createHash("sha256")
    .update([parts.promptVersion, parts.model, parts.system, parts.user].join("\u0000"))
    .digest("hex");
}

/** Het laatste geslaagde antwoord voor deze hash, of null. */
export async function cachedAnswer(hash: string): Promise<{ llmCallId: number; answer: Answer } | null> {
  const [row] = await db
    .select({ id: llmCalls.id, output: llmCalls.output })
    .from(llmCalls)
    .where(and(eq(llmCalls.inputHash, hash), eq(llmCalls.status, "ok")))
    .orderBy(desc(llmCalls.id))
    .limit(1);
  return row ? { llmCallId: row.id, answer: row.output as Answer } : null;
}

export type CallLogRow = Omit<typeof llmCalls.$inferInsert, "id" | "createdAt">;

/** Eén call loggen (ook mislukte calls); geeft het id terug. */
export async function saveCall(row: CallLogRow): Promise<number> {
  const [saved] = await db.insert(llmCalls).values(row).returning({ id: llmCalls.id });
  return saved.id;
}
