// src/lib/proposals/fingerprint.ts
// Vaste sleutel van een voorstel, stabiel over runs heen: hash van regel + dossier + betrokken posten.
// Bewust niet in de hash: score, reden, instructie, bedragen. Zo blijft feedback aan een voorstel
// hangen als de punten of drempels wijzigen. Een andere combinatie van posten = een ander voorstel.

import { createHash } from "node:crypto";

/** Verhogen = alle bestaande voorstellen krijgen een nieuwe identiteit (en verliezen hun feedback). */
const VERSION = "v1";

/** `sourceIds` = Adsolut-id's van alle betrokken posten (betalingen + facturen); volgorde maakt niet uit. */
export function fingerprint(rule: string, dossierId: number, sourceIds: string[]): string {
  if (sourceIds.length === 0) throw new Error("Fingerprint zonder posten");
  const sorted = [...sourceIds].sort();
  if (new Set(sorted).size !== sorted.length) throw new Error("Fingerprint met dubbele post");
  return createHash("sha256")
    .update(`${VERSION}|${rule}|${dossierId}|${sorted.join(",")}`)
    .digest("hex");
}
