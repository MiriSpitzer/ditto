// src/lib/matching/triage.ts
// Stap 3 van de matching: score → voorstel / twijfel / weg, met de drempels van het dossier.
// Twijfelgevallen gaan later naar Claude (stap 4); tot dan worden ze opgeslagen maar niet getoond.
// Pure functie, voor alle regels dezelfde.

import type { MatchSettings } from "./candidates";

export type TriageKind = "proposal" | "doubt";

type Triageable = { score: { score: number }; tie: boolean; requiresReview?: boolean };

/**
 * - score ≥ highThreshold → voorstel, behalve bij een tie (gelijke score met een botsende groep)
 *   of `requiresReview` (regels 2/3: geen naam en geen referentie): dan twijfel.
 * - score < lowThreshold → weg (`null`).
 * - daartussen → twijfel.
 */
export function triage(
  group: Triageable,
  settings: Pick<MatchSettings, "highThreshold" | "lowThreshold">,
): TriageKind | null {
  if (settings.lowThreshold > settings.highThreshold) {
    throw new Error(`Ongeldige drempels: lowThreshold ${settings.lowThreshold} > highThreshold ${settings.highThreshold}`);
  }
  const { score } = group.score;
  if (score < settings.lowThreshold) return null;
  if (score >= settings.highThreshold && !group.tie && !group.requiresReview) return "proposal";
  return "doubt";
}

/** Alle groepen door de triage; wat wegvalt, verdwijnt uit de lijst. Volgorde blijft behouden. */
export function triageAll<G extends Triageable>(
  groups: G[],
  settings: Pick<MatchSettings, "highThreshold" | "lowThreshold">,
): (G & { kind: TriageKind })[] {
  return groups.flatMap((g) => {
    const kind = triage(g, settings);
    return kind ? [{ ...g, kind }] : [];
  });
}