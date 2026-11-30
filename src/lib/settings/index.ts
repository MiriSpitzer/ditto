// src/lib/settings/index.ts
// Matching-instellingen per dossier: de default-rij (dossierId = NULL) aangevuld met de rij van
// het dossier. Een lege kolom in de dossier-rij = de waarde van de default-rij (harde regel 2).

import { eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import type { MatchSettings } from "@/src/lib/matching/candidates";

type SettingsRow = typeof settings.$inferSelect;

const KEYS = ["daysBefore", "daysAfter", "maxDifferenceCents", "highThreshold", "lowThreshold"] as const;

export async function loadMatchSettings(dossierId: number): Promise<MatchSettings> {
  const rows = await db
    .select()
    .from(settings)
    .where(or(isNull(settings.dossierId), eq(settings.dossierId, dossierId)));
  return resolveSettings(
    rows.find((r) => r.dossierId === null),
    rows.find((r) => r.dossierId === dossierId),
  );
}

/** Pure functie: default + eigen rij → volledige, gecontroleerde instellingen. */
export function resolveSettings(
  defaults: Pick<SettingsRow, (typeof KEYS)[number]> | undefined,
  own: Pick<SettingsRow, (typeof KEYS)[number]> | undefined,
): MatchSettings {
  if (!defaults) throw new Error("Geen default-rij in settings (dossierId = NULL): migratie 0005 gedraaid?");

  const resolved = {} as MatchSettings;
  for (const key of KEYS) {
    const value = own?.[key] ?? defaults[key];
    // De check-constraint garandeert een volledige default-rij; dit vangt een handmatig gewiste waarde op.
    if (value === null || !Number.isInteger(value) || value < 0) {
      throw new Error(`Ongeldige instelling ${key}: ${value}`);
    }
    resolved[key] = value;
  }
  if (resolved.lowThreshold > resolved.highThreshold) {
    throw new Error(`Ongeldige drempels: lowThreshold ${resolved.lowThreshold} > highThreshold ${resolved.highThreshold}`);
  }
  return resolved;
}
