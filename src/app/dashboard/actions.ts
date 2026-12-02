"use server";
// src/app/dashboard/actions.ts
// Server actions van het dashboard (altijd POST: harde regel 11). Elke action controleert zelf de
// toegang: een server action kan ook buiten de pagina om aangeroepen worden.
// Geen logica hier: die zit in src/lib/.

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { checkBasicAuth } from "@/src/lib/dashboard/auth";
import { FeedbackNotAllowedError, toggleFeedback, type Verdict } from "@/src/lib/dashboard/feedback";
import { visibleFingerprints } from "@/src/lib/dashboard/load";
import { RunAlreadyActiveError, runNightly } from "@/src/lib/jobs/nightly";

async function authorized(): Promise<boolean> {
  return checkBasicAuth((await headers()).get("authorization")) === "ok";
}

const FeedbackInput = z.object({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  verdict: z.enum(["correct", "incorrect"]),
});

export type FeedbackResult = { ok: true; feedback: Verdict | null } | { ok: false; error: string };

/** Klik op ✓ of ✗ bij een twijfelgeval. Zelfde knop opnieuw = feedback leegmaken. */
export async function giveFeedback(fingerprint: string, verdict: Verdict): Promise<FeedbackResult> {
  if (!(await authorized())) return { ok: false, error: "Niet aangemeld." };
  const input = FeedbackInput.safeParse({ fingerprint, verdict });
  if (!input.success) return { ok: false, error: "Ongeldige feedback." };
  try {
    return { ok: true, feedback: await toggleFeedback(input.data.fingerprint, input.data.verdict) };
  } catch (e) {
    if (e instanceof FeedbackNotAllowedError) return { ok: false, error: "Feedback is hier niet mogelijk." };
    console.error("[dashboard] feedback opslaan mislukt:", e);
    return { ok: false, error: "Opslaan mislukt. Probeer opnieuw." };
  }
}

export type SyncResult = { ok: boolean; message: string };

// TIJDELIJK: verwijderen na pilot (vervangen door scheduler, stap 7)
/** Dezelfde run als scripts/nightly.ts; daarna het resultaat zoals de boekhouder het ziet. */
export async function runSync(): Promise<SyncResult> {
  if (!(await authorized())) return { ok: false, message: "Niet aangemeld." };
  const before = await visibleFingerprints();
  let partial = false;
  try {
    const report = await runNightly("dashboard");
    partial = report.status === "partial";
  } catch (e) {
    if (e instanceof RunAlreadyActiveError) return { ok: false, message: "Er loopt al een synchronisatie." };
    console.error("[dashboard] synchronisatie mislukt:", e);
    return { ok: false, message: "Synchronisatie mislukt. De gegevens van de vorige sync blijven staan." };
  }
  const after = await visibleFingerprints();
  const gone = [...before].filter((f) => !after.has(f)).length;
  const added = [...after].filter((f) => !before.has(f)).length;
  refresh();
  return {
    ok: true,
    message:
      `Sync klaar: ${gone} ${gone === 1 ? "voorstel" : "voorstellen"} verdwenen, ${added} nieuw` +
      (partial ? " (niet alle dossiers konden gesynchroniseerd worden)" : ""),
  };
}
