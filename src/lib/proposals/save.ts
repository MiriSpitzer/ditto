// src/lib/proposals/save.ts
// Voorstellen van één dossier opslaan na een run, in één transactie. Alle regels samen in één
// aanroep: stap 3 kijkt naar alle voorstellen van het dossier.
//   1. upsert op fingerprint (score, reden, instructie worden bijgewerkt; firstSeenAt blijft)
//   2. betrokken posten en banklijnen in proposalItems (liggen vast via de fingerprint)
//   3. voorstellen die deze run niet meer gevonden werden: is niets ervan nog "open"
//      (open posten gesloten via closedAt, banklijnen verdwenen omdat ze omgeboekt of gewijzigd
//      zijn), dan resolvedAt = nu. Anders blijven ze staan (niet meer actueel).
// Er wordt niets verwijderd: de geschiedenis en de feedback blijven bewaard.

import { and, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { bookingLines, openItems, proposalItems, proposals } from "@/db/schema";
import { describeScore } from "@/src/lib/matching/candidates";
import type { MatchGroup } from "@/src/lib/matching/open-payments";
import type { BankLineGroup } from "@/src/lib/matching/bank-lines";
import type { FinalKind } from "@/src/lib/matching/validate";
import { fingerprint } from "./fingerprint";

/** Een groep na triage, conflicten en de Claude-stap. Zonder decidedBy/llmCallId: "code", geen call. */
export type TriagedGroup = (MatchGroup | BankLineGroup) & {
  kind: FinalKind;
  decidedBy?: "code" | "claude";
  llmCallId?: number | null;
};

export type SaveResult = {
  proposals: number; // kind = proposal (code of via Claude)
  viaClaude: number; // waarvan via Claude
  doubts: number;    // kind = doubt
  rejected: number;  // kind = rejected (door Claude afgewezen twijfel)
  created: number;   // nieuw in deze run (eerder nooit gezien)
  resolved: number;  // niet meer gevonden en alles verwerkt in Adsolut
  stale: number;     // niet meer gevonden, maar niet (volledig) verwerkt
};

type ItemRow = Omit<typeof proposalItems.$inferInsert, "proposalId">;

/** Fingerprint van een groep, zonder op te slaan (bv. om ✗-feedback toe te passen vóór de matching verder gaat). */
export function groupFingerprint(dossierId: number, g: MatchGroup | BankLineGroup): string {
  return fingerprint(g.rule, dossierId, contents(g).sourceIds);
}

/** Wat een groep bevat: rijen voor proposalItems en de bron-id's voor de fingerprint. */
function contents(g: MatchGroup | BankLineGroup): { items: ItemRow[]; sourceIds: string[] } {
  const invoices: ItemRow[] = g.invoices.map((i) => ({ openItemId: i.id, role: "invoice" }));
  if ("bankLine" in g) {
    return {
      items: [{ bookingLineKey: g.bankLine.lineKey, role: "bankLine" }, ...invoices],
      // "line:" voorkomt elke verwarring tussen een lineKey en een Adsolut-id.
      sourceIds: [`line:${g.bankLine.lineKey}`, ...g.invoices.map((i) => i.sourceId)],
    };
  }
  return {
    items: [...g.payments.map((i): ItemRow => ({ openItemId: i.id, role: "payment" })), ...invoices],
    sourceIds: [...g.payments, ...g.invoices].map((i) => i.sourceId),
  };
}

export async function saveProposals(
  dossierId: number,
  runId: number,
  groups: TriagedGroup[],
  now: Date = new Date(),
): Promise<SaveResult> {
  const rows = groups.map((g) => {
    const { items, sourceIds } = contents(g);
    return { group: g, items, fingerprint: fingerprint(g.rule, dossierId, sourceIds) };
  });

  return db.transaction(async (tx) => {
    const known = rows.length === 0 ? [] : await tx
      .select({ fingerprint: proposals.fingerprint })
      .from(proposals)
      .where(inArray(proposals.fingerprint, rows.map((r) => r.fingerprint)));
    const knownSet = new Set(known.map((k) => k.fingerprint));

    // 1 + 2: upsert van de voorstellen en hun posten/banklijnen
    for (const { group: g, items, fingerprint: fp } of rows) {
      const [saved] = await tx
        .insert(proposals)
        .values({
          dossierId,
          fingerprint: fp,
          rule: g.rule,
          kind: g.kind,
          partyKind: g.partyKind,
          partySourceId: g.partySourceId,
          differenceCents: g.score.differenceCents,
          score: g.score.score,
          scoreDetails: g.score.details,
          reason: describeScore(g.score.details),
          instruction: g.instruction,
          firstSeenAt: now,
          lastSeenAt: now,
          lastRunId: runId,
          resolvedAt: null,
          decidedBy: g.decidedBy ?? "code",
          llmCallId: g.llmCallId ?? null,
        })
        .onConflictDoUpdate({
          target: proposals.fingerprint,
          set: {
            kind: g.kind,
            differenceCents: g.score.differenceCents,
            score: g.score.score,
            scoreDetails: g.score.details,
            reason: describeScore(g.score.details),
            instruction: g.instruction,
            lastSeenAt: now,
            lastRunId: runId,
            resolvedAt: null, // opnieuw gevonden = (weer) open
            decidedBy: g.decidedBy ?? "code",
            llmCallId: g.llmCallId ?? null,
          },
        })
        .returning({ id: proposals.id });

      await tx
        .insert(proposalItems)
        .values(items.map((i) => ({ ...i, proposalId: saved.id })))
        .onConflictDoNothing();
    }

    // 3: niet meer gevonden in deze run
    const notSeen = and(
      eq(proposals.dossierId, dossierId),
      ne(proposals.lastRunId, runId),
      isNull(proposals.resolvedAt),
    );
    // "Nog open": een open post zonder closedAt, of een banklijn waarvan de lineKey nog bestaat.
    const stillOpen = tx
      .select({ one: sql`1` })
      .from(proposalItems)
      .leftJoin(openItems, eq(openItems.id, proposalItems.openItemId))
      .where(and(
        eq(proposalItems.proposalId, proposals.id),
        sql`(
          (${proposalItems.openItemId} IS NOT NULL AND ${openItems.closedAt} IS NULL)
          OR (${proposalItems.bookingLineKey} IS NOT NULL AND EXISTS (
            SELECT 1 FROM ${bookingLines}
            WHERE ${bookingLines.dossierId} = ${proposals.dossierId}
              AND ${bookingLines.lineKey} = ${proposalItems.bookingLineKey}))
        )`,
      ));
    const resolved = await tx
      .update(proposals)
      .set({ resolvedAt: now })
      .where(and(notSeen, notExists(stillOpen)))
      .returning({ id: proposals.id });
    const stale = await tx.$count(proposals, notSeen);

    return {
      proposals: groups.filter((g) => g.kind === "proposal").length,
      viaClaude: groups.filter((g) => g.kind === "proposal" && g.decidedBy === "claude").length,
      doubts: groups.filter((g) => g.kind === "doubt").length,
      rejected: groups.filter((g) => g.kind === "rejected").length,
      created: rows.filter((r) => !knownSet.has(r.fingerprint)).length,
      resolved: resolved.length,
      stale,
    };
  });
}
