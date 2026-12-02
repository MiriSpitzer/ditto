// src/lib/dashboard/auth.ts
// Basic auth voor het dashboard tijdens de pilot (harde regel 5: tot stap 7 geen tokens).
// Gebruikt door src/proxy.ts (elke request) én door de server actions (die kunnen ook buiten de pagina
// om aangeroepen worden; de proxy alleen is geen voldoende grens).
// Zonder DASHBOARD_USER en DASHBOARD_PASSWORD is er geen toegang: het dashboard staat nooit per ongeluk open.
// Geen database, geen andere imports: ook bruikbaar in de proxy.

import { timingSafeEqual } from "node:crypto";

export type AuthResult = "ok" | "notConfigured" | "unauthorized";

export function checkBasicAuth(authorization: string | null): AuthResult {
  const user = process.env.DASHBOARD_USER;
  const password = process.env.DASHBOARD_PASSWORD;
  if (!user || !password) return "notConfigured";
  if (!authorization?.startsWith("Basic ")) return "unauthorized";

  const decoded = Buffer.from(authorization.slice("Basic ".length), "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep < 0) return "unauthorized";
  // Beide vergelijken, ook als de eerste al fout is: geen verschil in tijd tussen "naam fout" en "wachtwoord fout".
  const userOk = safeEqual(decoded.slice(0, sep), user);
  const passwordOk = safeEqual(decoded.slice(sep + 1), password);
  return userOk && passwordOk ? "ok" : "unauthorized";
}

/** Vergelijking in constante tijd. */
function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}
