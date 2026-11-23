// scripts/adsolut-auth.ts
// Eenmalige login bij Adsolut. Gebruik:
//   npx tsx --env-file=.env.local scripts/adsolut-auth.ts           -> login + tokens opslaan
//   npx tsx --env-file=.env.local scripts/adsolut-auth.ts refresh   -> refresh testen
//
// Poort 443: op macOS/Linux kan dit sudo vragen (poorten < 1024). Op Windows werkt het gewoon.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import { exec } from "node:child_process";
import {
  configFromEnv,
  buildAuthorizeUrl,
  exchangeCode,
  refreshTokens,
  type AdsolutTokens,
} from "../src/lib/adsolut/oauth"
const TOKEN_FILE = ".tokens.json";
const cfg = configFromEnv();

function saveTokens(t: AdsolutTokens) {
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2), { mode: 0o600 });
  console.log(`✔ Tokens opgeslagen in ${TOKEN_FILE}`);
  console.log(`  scopes:        ${t.scope ?? "(niet meegegeven)"}`);
  console.log(`  refresh token: ${t.refresh_token ? "JA" : "NEE ⚠ (offline_access ontbreekt?)"}`);
  console.log(`  vervalt:       ${new Date(t.expires_at).toLocaleString("nl-BE")}`);
}

/** Optionele echte API-call, zodat je ter plaatse ziet dat de testdossiers zichtbaar zijn. */
async function testCall(t: AdsolutTokens) {
  const url = process.env.ADSOLUT_TEST_URL;
  if (!url) {
    console.log("ℹ Geen ADSOLUT_TEST_URL ingesteld, API-test overgeslagen.");
    return;
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/json" },
  });
  const body = await res.text();
  console.log(`\nGET ${url} -> ${res.status}`);
  console.log(body.slice(0, 2000));
}

async function login() {
  const state = crypto.randomBytes(16).toString("hex");
  const authUrl = buildAuthorizeUrl(cfg, state);
  const redirect = new URL(cfg.redirectUri);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", cfg.redirectUri);
    if (url.pathname !== redirect.pathname) {
      res.writeHead(404).end();
      return;
    }
    const send = (msg: string) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<html><body style="font-family:sans-serif;padding:40px"><h2>${msg}</h2></body></html>`);
    };

    try {
      const err = url.searchParams.get("error");
      if (err) throw new Error(`${err}: ${url.searchParams.get("error_description") ?? ""}`);
      if (url.searchParams.get("state") !== state) throw new Error("State klopt niet");
      const code = url.searchParams.get("code");
      if (!code) throw new Error("Geen code ontvangen");

      const tokens = await exchangeCode(cfg, code);
      saveTokens(tokens);
      send("✔ Verbonden met Adsolut. Je mag dit venster sluiten.");
      await testCall(tokens);
    } catch (e) {
      console.error("✖ Login mislukt:", (e as Error).message);
      send("✖ Login mislukt. Bekijk de terminal voor details.");
    } finally {
      server.close();
    }
  });

  server.listen(Number(redirect.port || 80), () => {
    console.log(`Callback-server luistert op ${cfg.redirectUri}`);
    console.log(`\nOpen deze URL als hij niet vanzelf opent:\n${authUrl}\n`);
    const opener =
      process.platform === "win32" ? `start "" "${authUrl}"` :
      process.platform === "darwin" ? `open "${authUrl}"` : `xdg-open "${authUrl}"`;
    exec(opener);
  });
}

async function refresh() {
  const current: AdsolutTokens = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  if (!current.refresh_token) throw new Error("Geen refresh token in .tokens.json");
  const t = await refreshTokens(cfg, current.refresh_token);
  saveTokens(t);
  await testCall(t);
}

(process.argv[2] === "refresh" ? refresh() : login()).catch((e) => {
  console.error("✖", e.message);
  process.exit(1);
});