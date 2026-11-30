// src/lib/proposals/save.ts
// Voorstellen van één dossier opslaan na een run, in één transactie:
//   1. upsert op fingerprint (score, reden, instructie worden bijgewerkt; firstSeenAt blijft)
//   2. betrokken posten in proposalItems (liggen vast via de fingerprint)
//   3. voorstellen die deze run niet meer gevonden werden: zijn al hun posten gesloten
//      (closedAt), dan resolvedAt = nu. Anders blijven ze staan (niet meer actueel).
// Er wordt niets verwijderd: de geschiedenis en de feedback blijven bewaard.

import { and, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { openItems, proposalItems, proposals } from "@/db/schema";
import { describeScore } from "@/src/lib/matching/candidates";
import type { MatchGroup } from "@/src/lib/matching/open-payments";
import type { TriageKind } from "@/src/lib/matching/triage";
import { fingerprint } from "./fingerprint";

export type TriagedGroup = MatchGroup & { kind: TriageKind };

export type SaveResult = {
  proposals: number; // kind = proposal
  doubts: number;    // kind = doubt
  created: number;   // nieuw in deze run (eerder nooit gezien)
  resolved: number;  // niet meer gevonden en alle posten afgepunt in Adsolut
  stale: number;     // niet meer gevonden, maar niet (volledig) afgepunt
};

export async function saveProposals(
  dossierId: number,
  runId: number,
  groups: TriagedGroup[],
  now: Date = new Date(),
): Promise<SaveResult> {
  const rows = groups.map((g) => ({
    group: g,
    fingerprint: fingerprint(g.rule, dossierId, [...g.payments, ...g.invoices].map((i) => i.sourceId)),
  }));

  return db.transaction(async (tx) => {
    const known = rows.length === 0 ? [] : await tx
      .select({ fingerprint: proposals.fingerprint })
      .from(proposals)
      .where(inArray(proposals.fingerprint, rows.map((r) => r.fingerprint)));
    const knownSet = new Set(known.map((k) => k.fingerprint));

    // 1 + 2: upsert van de voorstellen en hun posten
    for (const { group: g, fingerprint: fp } of rows) {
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
          },
        })
        .returning({ id: proposals.id });

      await tx
        .insert(proposalItems)
        .values([
          ...g.payments.map((i) => ({ proposalId: saved.id, openItemId: i.id, role: "payment" as const })),
          ...g.invoices.map((i) => ({ proposalId: saved.id, openItemId: i.id, role: "invoice" as const })),
        ])
        .onConflictDoNothing();
    }

    // 3: niet meer gevonden in deze run
    const notSeen = and(
      eq(proposals.dossierId, dossierId),
      ne(proposals.lastRunId, runId),
      isNull(proposals.resolvedAt),
    );
    const resolved = await tx
      .update(proposals)
      .set({ resolvedAt: now })
      .where(and(
        notSeen,
        notExists(
          tx.select({ one: sql`1` })
            .from(proposalItems)
            .innerJoin(openItems, eq(openItems.id, proposalItems.openItemId))
            .where(and(eq(proposalItems.proposalId, proposals.id), isNull(openItems.closedAt))),
        ),
      ))
      .returning({ id: proposals.id });
    const stale = await tx.$count(proposals, notSeen);

    return {
      proposals: groups.filter((g) => g.kind === "proposal").length,
      doubts: groups.filter((g) => g.kind === "doubt").length,
      created: rows.filter((r) => !knownSet.has(r.fingerprint)).length,
      resolved: resolved.length,
      stale,
    };
  });
}
