// scripts/adsolut-probe.ts
// Verkenning: roep één Adsolut-endpoint aan en toon welke velden er binnenkomen.
// Gebruik:
//   npx tsx --env-file=.env.local scripts/adsolut-probe.ts <pad-of-url> [--examples]
// Voorbeelden:
//   npx tsx --env-file=.env.local scripts/adsolut-probe.ts /administrations
//   npx tsx --env-file=.env.local scripts/adsolut-probe.ts https://.../volledige/url --examples
//
// - Een relatief pad wordt achter ADSOLUT_API_BASE_URL geplakt.
// - Vervallen access token wordt automatisch ververst (en .tokens.json bijgewerkt).
// - De ruwe response komt in .api-samples/ (gitignored: bevat echte klantdata!).
// - Standaard tonen we alleen veldnamen en types; --examples toont ook één voorbeeldwaarde.

import fs from "node:fs";
import path from "node:path";
import { configFromEnv, refreshTokens, type AdsolutTokens } from "../src/lib/adsolut/oauth";

const TOKEN_FILE = ".tokens.json";
const SAMPLE_DIR = ".api-samples";

async function getAccessToken(): Promise<string> {
  let t: AdsolutTokens = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  if (Date.now() > t.expires_at - 60_000) {
    if (!t.refresh_token) throw new Error("Access token vervallen en geen refresh token. Log opnieuw in.");
    console.log("ℹ Access token vervallen, ververst...");
    t = await refreshTokens(configFromEnv(), t.refresh_token);
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2), { mode: 0o600 });
  }
  return t.access_token;
}

type FieldStats = { types: Set<string>; count: number; example?: unknown };

/** Loopt recursief door de JSON en verzamelt per pad (arrays samengevoegd als []) de types. */
function collect(value: unknown, p: string, out: Map<string, FieldStats>) {
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  const s = out.get(p) ?? { types: new Set(), count: 0 };
  s.types.add(type);
  s.count++;
  if (s.example === undefined && type !== "null" && type !== "object" && type !== "array") s.example = value;
  out.set(p, s);

  if (Array.isArray(value)) value.forEach((v) => collect(v, `${p}[]`, out));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) collect(v, p ? `${p}.${k}` : k, out);
}

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith("--"));
  const showExamples = args.includes("--examples");
  if (!target) throw new Error("Geef een pad of URL mee, bv. /administrations");

  const base = process.env.ADSOLUT_API_BASE_URL;
  if (!target.startsWith("http") && !base) throw new Error("Zet ADSOLUT_API_BASE_URL in .env.local of geef een volledige URL.");
  const url = target.startsWith("http") ? target : base!.replace(/\/$/, "") + "/" + target.replace(/^\//, "");

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${await getAccessToken()}`, Accept: "application/json" },
  });
  const text = await res.text();
  console.log(`GET ${url} -> ${res.status} ${res.statusText}`);
  console.log(`content-type: ${res.headers.get("content-type")}`);
  if (!res.ok) {
    console.log(text.slice(0, 2000));
    process.exit(1);
  }

  fs.mkdirSync(SAMPLE_DIR, { recursive: true });
  const file = path.join(SAMPLE_DIR, url.replace(/^https?:\/\//, "").replace(/[^a-z0-9]+/gi, "_").slice(0, 120) + ".json");
  fs.writeFileSync(file, text);
  console.log(`✔ Ruwe response opgeslagen in ${file}\n`);

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    console.log("Response is geen JSON:\n" + text.slice(0, 2000));
    return;
  }

  const fields = new Map<string, FieldStats>();
  collect(json, "", fields);
  const width = Math.max(...[...fields.keys()].map((k) => k.length), 5);
  for (const [p, s] of fields) {
    const line = `${(p || "(root)").padEnd(width)}  ${[...s.types].join(" | ").padEnd(22)} n=${s.count}`;
    console.log(showExamples && s.example !== undefined ? `${line}  e.g. ${JSON.stringify(s.example).slice(0, 60)}` : line);
  }
}

main().catch((e) => {
  console.error("✖", (e as Error).message);
  process.exit(1);
});
