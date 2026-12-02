// src/lib/dashboard/feedback.ts
// Feedback (✓/✗) op twijfelgevallen, gekoppeld aan de fingerprint (blijft gelden over runs heen).
// Elke klik is een nieuwe rij in proposalFeedback; de laatste rij per fingerprint geldt.
// Een tweede klik op dezelfde knop zet de feedback terug op leeg ("cleared"); de server beslist dat
// op basis van de laatste rij, zodat twee snelle klikken geen verkeerde toestand geven.
// Enkel via een POST (server action) aanroepen: harde regel 11.

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { proposalFeedback, proposals } from "@/db/schema";
import { getVisibleDossiers } from "./visible";

export type Verdict = "correct" | "incorrect";

/** Laatste feedback per fingerprint; "cleared" telt als geen feedback. */
export async function latestFeedback(fingerprints: string[]): Promise<Map<string, Verdict>> {
  if (fingerprints.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([proposalFeedback.fingerprint], {
      fingerprint: proposalFeedback.fingerprint,
      verdict: proposalFeedback.verdict,
    })
    .from(proposalFeedback)
    .where(inArray(proposalFeedback.fingerprint, fingerprints))
    .orderBy(proposalFeedback.fingerprint, desc(proposalFeedback.createdAt), desc(proposalFeedback.id));
  return new Map(rows.flatMap((r) => (r.verdict === "cleared" ? [] : [[r.fingerprint, r.verdict] as const])));
}

/**
 * Fingerprints van de voorstellen van een dossier waarvan de laatste feedback ✗ is. De matching laat ze
 * vanaf de volgende run weg (negeerlijst): een klik op ✗ verandert niets op het scherm, maar bij de
 * volgende sync komt het voorstel niet meer terug. Een tweede klik op ✗ (leegmaken) heft dat weer op.
 */
export async function rejectedFingerprints(dossierId: number): Promise<Set<string>> {
  const rows = await db
    .selectDistinctOn([proposalFeedback.fingerprint], {
      fingerprint: proposalFeedback.fingerprint,
      verdict: proposalFeedback.verdict,
    })
    .from(proposalFeedback)
    .innerJoin(proposals, eq(proposals.fingerprint, proposalFeedback.fingerprint))
    .where(eq(proposals.dossierId, dossierId))
    .orderBy(proposalFeedback.fingerprint, desc(proposalFeedback.createdAt), desc(proposalFeedback.id));
  return new Set(rows.filter((r) => r.verdict === "incorrect").map((r) => r.fingerprint));
}

export class FeedbackNotAllowedError extends Error {
  constructor() {
    super("Feedback is enkel mogelijk op een twijfelgeval van een zichtbaar dossier");
    this.name = "FeedbackNotAllowedError";
  }
}

/**
 * Klik op ✓ (correct) of ✗ (incorrect). Zelfde knop als de huidige feedback → leeg maken.
 * Geeft de nieuwe toestand terug. Enkel twijfelgevallen van een zichtbaar dossier (harde regel 5).
 */
export async function toggleFeedback(fingerprint: string, clicked: Verdict): Promise<Verdict | null> {
  const visibleIds = (await getVisibleDossiers()).map((d) => d.id);
  const [proposal] = visibleIds.length === 0 ? [] : await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(
      eq(proposals.fingerprint, fingerprint),
      eq(proposals.kind, "doubt"),
      inArray(proposals.dossierId, visibleIds),
    ))
    .limit(1);
  if (!proposal) throw new FeedbackNotAllowedError();

  return db.transaction(async (tx) => {
    await tx.execute(lockFingerprint(fingerprint));
    const [last] = await tx
      .select({ verdict: proposalFeedback.verdict })
      .from(proposalFeedback)
      .where(eq(proposalFeedback.fingerprint, fingerprint))
      .orderBy(desc(proposalFeedback.createdAt), desc(proposalFeedback.id))
      .limit(1);
    const next = last?.verdict === clicked ? "cleared" : clicked;
    await tx.insert(proposalFeedback).values({ fingerprint, verdict: next });
    return next === "cleared" ? null : next;
  });
}

/** Transactie-lock per fingerprint: twee gelijktijdige klikken op hetzelfde voorstel na elkaar verwerken. */
function lockFingerprint(fingerprint: string) {
  return sql`SELECT pg_advisory_xact_lock(hashtext(${fingerprint}))`;
}
