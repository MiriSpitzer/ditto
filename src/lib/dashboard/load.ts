// src/lib/dashboard/load.ts
// Alles wat het dashboard toont, uit PostgreSQL (nooit live uit Adsolut). Enkel voor de dossiers van
// getVisibleDossiers(). Per dossier de voorstellen van zijn laatste run:
//   - kind = proposal of doubt (rejected = door Claude afgewezen: niet tonen)
//   - zonder resolvedAt, en lastRunId = de laatste run van dat dossier (wat niet meer gevonden werd, valt weg)
// Vaste aantal queries, ongeacht het aantal voorstellen. Dossiers zonder voorstellen vallen weg.

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bookingLines,
  bookingTransactions,
  ledgers,
  llmCalls,
  openItems,
  parties,
  proposalItems,
  proposals,
  runs,
} from "@/db/schema";
import { toSignedCents } from "@/src/lib/matching/candidates";
import { describeProposal, sortForDossier, type ProposalCard, type ViewItem, type ViewProposal } from "./describe";
import { latestFeedback, type Verdict } from "./feedback";
import { getVisibleDossiers } from "./visible";

export type CardWithFeedback = ProposalCard & { feedback: Verdict | null };
export type DossierView = { dossierId: number; name: string; cards: CardWithFeedback[] };
export type DashboardData = { lastSync: Date | null; dossiers: DossierView[] };

export async function loadDashboard(): Promise<DashboardData> {
  const visible = await getVisibleDossiers();
  const lastSync = await lastSyncAt();
  if (visible.length === 0) return { lastSync, dossiers: [] };
  const dossierIds = visible.map((d) => d.id);

  // 1. Voorstellen van de laatste run per dossier
  const rows = await db
    .select({
      id: proposals.id,
      dossierId: proposals.dossierId,
      fingerprint: proposals.fingerprint,
      rule: proposals.rule,
      kind: proposals.kind,
      decidedBy: proposals.decidedBy,
      partyKind: proposals.partyKind,
      partySourceId: proposals.partySourceId,
      score: proposals.score,
      differenceCents: proposals.differenceCents,
      scoreDetails: proposals.scoreDetails,
      llmCallId: proposals.llmCallId,
    })
    .from(proposals)
    .where(shownOnDashboard(dossierIds));
  if (rows.length === 0) return { lastSync, dossiers: [] };
  const proposalIds = rows.map((r) => r.id);

  // 2. Open posten per voorstel
  const itemRows = await db
    .select({
      proposalId: proposalItems.proposalId,
      role: proposalItems.role,
      identifier: openItems.identifier,
      documentType: openItems.documentType,
      documentNumber: openItems.documentNumber,
      documentDate: openItems.documentDate,
      ogm: openItems.ogm,
      description: openItems.description,
      direction: openItems.direction,
      amountCents: openItems.amountCents,
    })
    .from(proposalItems)
    .innerJoin(openItems, eq(openItems.id, proposalItems.openItemId))
    .where(inArray(proposalItems.proposalId, proposalIds))
    .orderBy(openItems.documentDate, openItems.id);

  // 3. Banklijnen per voorstel (regels 2 en 3), via de vaste lineKey
  const lineRows = await db
    .select({
      proposalId: proposalItems.proposalId,
      journalCode: bookingTransactions.journalCode,
      documentNumber: bookingTransactions.documentNumber,
      documentDate: bookingTransactions.documentDate,
      ledgerNumber: ledgers.ledgerNumber,
      description: bookingLines.description,
      direction: bookingLines.direction,
      amountCents: bookingLines.amountCents,
    })
    .from(proposalItems)
    .innerJoin(proposals, eq(proposals.id, proposalItems.proposalId))
    .innerJoin(bookingLines, and(
      eq(bookingLines.dossierId, proposals.dossierId),
      eq(bookingLines.lineKey, proposalItems.bookingLineKey),
    ))
    .innerJoin(bookingTransactions, eq(bookingTransactions.id, bookingLines.bookingTransactionId))
    .innerJoin(ledgers, and(eq(ledgers.dossierId, bookingLines.dossierId), eq(ledgers.sourceId, bookingLines.ledgerSourceId)))
    .where(inArray(proposalItems.proposalId, proposalIds));

  // 4. Namen van de partijen
  const partyRows = await db
    .select({ dossierId: parties.dossierId, kind: parties.kind, sourceId: parties.sourceId, name: parties.name })
    .from(parties)
    .where(or(...rows.map((r) => and(
      eq(parties.dossierId, r.dossierId),
      eq(parties.kind, r.partyKind),
      eq(parties.sourceId, r.partySourceId),
    ))));
  const partyName = new Map(partyRows.map((p) => [`${p.dossierId}|${p.kind}|${p.sourceId}`, p.name]));

  // 5. Antwoord van Claude (reden en keuze) bij voorstellen met een gekoppelde call
  const callIds = rows.flatMap((r) => (r.llmCallId === null ? [] : [r.llmCallId]));
  const callRows = callIds.length === 0 ? [] : await db
    .select({ id: llmCalls.id, output: llmCalls.output })
    .from(llmCalls)
    .where(inArray(llmCalls.id, callIds));
  const claude = new Map(callRows.map((c) => {
    const o = c.output as { choice?: string | null; confidence?: string; reason?: string } | null;
    const levels = ["high", "medium", "low"] as const;
    const confidence = levels.find((l) => l === o?.confidence) ?? null;
    return [c.id, o && typeof o.reason === "string" && confidence
      ? { choice: o.choice ?? null, confidence, reason: o.reason }
      : null];
  }));

  // 6. Laatste feedback per fingerprint
  const feedback = await latestFeedback(rows.map((r) => r.fingerprint));

  // Samenvoegen
  const items = groupBy(itemRows, (i) => i.proposalId);
  const lines = new Map(lineRows.map((l) => [l.proposalId, l]));
  const toItem = (i: (typeof itemRows)[number]): ViewItem => ({
    identifier: i.identifier,
    documentType: i.documentType,
    documentNumber: i.documentNumber,
    documentDate: i.documentDate,
    ogm: i.ogm,
    description: i.description,
    signedCents: toSignedCents(i.direction, i.amountCents),
  });

  const views = rows.map((r): ViewProposal & { dossierId: number } => {
    const own = items.get(r.id) ?? [];
    const line = lines.get(r.id);
    return {
      dossierId: r.dossierId,
      fingerprint: r.fingerprint,
      rule: r.rule,
      kind: r.kind as "proposal" | "doubt",
      decidedBy: r.decidedBy,
      partyKind: r.partyKind,
      partyName: partyName.get(`${r.dossierId}|${r.partyKind}|${r.partySourceId}`) ?? null,
      score: r.score,
      differenceCents: r.differenceCents,
      scoreDetails: r.scoreDetails as ViewProposal["scoreDetails"],
      payments: own.filter((i) => i.role === "payment").map(toItem),
      invoices: own.filter((i) => i.role === "invoice").map(toItem),
      bankLine: line ? {
        journalCode: line.journalCode,
        documentNumber: line.documentNumber,
        documentDate: line.documentDate,
        ledgerNumber: line.ledgerNumber,
        description: line.description,
        signedCents: toSignedCents(line.direction, line.amountCents),
      } : null,
      claude: r.llmCallId === null ? null : (claude.get(r.llmCallId) ?? null),
    };
  });

  const perDossier = groupBy(views, (v) => v.dossierId);
  const dossierViews = visible.flatMap((d): DossierView[] => {
    const list = perDossier.get(d.id);
    if (!list?.length) return [];
    const cards = sortForDossier(list).map((v) => ({
      ...describeProposal(v),
      feedback: feedback.get(v.fingerprint) ?? null,
    }));
    return [{ dossierId: d.id, name: d.name, cards }];
  });

  return { lastSync, dossiers: dossierViews };
}

/** Voorwaarde "staat op het dashboard": proposal/doubt, niet opgelost, uit de laatste run van het dossier. */
function shownOnDashboard(dossierIds: number[]) {
  return and(
    inArray(proposals.dossierId, dossierIds),
    inArray(proposals.kind, ["proposal", "doubt"]),
    isNull(proposals.resolvedAt),
    sql`${proposals.lastRunId} = (SELECT max(p2."lastRunId") FROM ${proposals} p2 WHERE p2."dossierId" = ${proposals.dossierId})`,
  );
}

/** Fingerprints van alles wat nu op het dashboard staat (voor "x verdwenen, y nieuw" na een sync). */
export async function visibleFingerprints(): Promise<Set<string>> {
  const dossierIds = (await getVisibleDossiers()).map((d) => d.id);
  if (dossierIds.length === 0) return new Set();
  const rows = await db.select({ fingerprint: proposals.fingerprint }).from(proposals).where(shownOnDashboard(dossierIds));
  return new Set(rows.map((r) => r.fingerprint));
}

/** Einde van de laatste run die (deels) gelukt is. */
async function lastSyncAt(): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: runs.finishedAt })
    .from(runs)
    .where(inArray(runs.status, ["succeeded", "partial"]))
    .orderBy(desc(runs.finishedAt))
    .limit(1);
  return row?.finishedAt ?? null;
}

function groupBy<T, K>(list: T[], key: (t: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const t of list) {
    const k = key(t);
    const arr = out.get(k);
    if (arr) arr.push(t);
    else out.set(k, [t]);
  }
  return out;
}
