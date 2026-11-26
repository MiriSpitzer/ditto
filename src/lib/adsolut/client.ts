// src/lib/adsolut/client.ts
// Leesclient voor de Adsolut API: access token (ver)nieuwen, GET met zod-validatie, paginering.
// Read-only: er is bewust geen POST/PUT/DELETE (harde regel 3).

import fs from "node:fs";
import type { z } from "zod";
import { configFromEnv, refreshTokens, type AdsolutTokens } from "./oauth";
import { page } from "./schemas";

const TOKEN_FILE = ".tokens.json"; // TODO(open vraag): tokenopslag op de remote server
const BASE = new URL(process.env.ADSOLUT_API_BASE_URL ?? "https://api.adsolut.com");
const PAGE_LIMIT = 100; // maximum van de API
const REFRESH_MARGIN_MS = 60_000;

export type Query = Record<string, string | number | Date | undefined>;

// ---------- Token ----------

let tokens: AdsolutTokens | undefined;
let refreshing: Promise<AdsolutTokens> | undefined;

async function accessToken(): Promise<string> {
  tokens ??= readTokens();
  if (Date.now() < tokens.expires_at - REFRESH_MARGIN_MS) return tokens.access_token;
  // Eén refresh tegelijk: de refresh token is sliding, een tweede gelijktijdige refresh
  // met dezelfde (intussen vervangen) refresh token kan mislukken.
  refreshing ??= refresh(tokens).finally(() => {
    refreshing = undefined;
  });
  tokens = await refreshing;
  return tokens.access_token;
}

function readTokens(): AdsolutTokens {
  if (!fs.existsSync(TOKEN_FILE)) {
    throw new Error(`${TOKEN_FILE} ontbreekt. Log in met scripts/adsolut-auth.ts.`);
  }
  return JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")) as AdsolutTokens;
}

async function refresh(current: AdsolutTokens): Promise<AdsolutTokens> {
  if (!current.refresh_token) {
    throw new Error("Access token vervallen en geen refresh token. Log opnieuw in met scripts/adsolut-auth.ts.");
  }
  const next = await refreshTokens(configFromEnv(), current.refresh_token);
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

// ---------- HTTP ----------

function buildUrl(path: string, query: Query = {}): URL {
  const url = new URL(path, BASE);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    url.searchParams.set(key, value instanceof Date ? value.toISOString() : String(value));
  }
  return url;
}

async function getJson(url: URL): Promise<unknown> {
  // De bearer token gaat enkel naar de Adsolut-host, ook als een next-link elders naartoe zou wijzen.
  if (url.origin !== BASE.origin) throw new Error(`Geweigerd: ${url.origin} is niet de Adsolut-API`);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${await accessToken()}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`GET ${url.pathname} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function parse<S extends z.ZodType>(schema: S, data: unknown, path: string): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issues = result.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join("; ");
  throw new Error(`Onverwachte response van ${path}: ${issues}`);
}

// ---------- Publiek ----------

/** Eén GET, gevalideerd met een zod-schema. Voor endpoints zonder paginering. */
export async function get<S extends z.ZodType>(path: string, schema: S, query?: Query): Promise<z.output<S>> {
  return parse(schema, await getJson(buildUrl(path, query)), path);
}

/**
 * Alle pagina's van een gepagineerd endpoint: volgt `links[rel=next]` tot die ontbreekt.
 * Stopt nooit op een korte pagina (open posten geven vaak minder dan `Limit` items terug).
 */
export async function getAll<S extends z.ZodType>(path: string, item: S, query: Query = {}): Promise<z.output<S>[]> {
  const schema = page(item);
  const all: z.output<S>[] = [];
  let url: URL | undefined = buildUrl(path, { ...query, Limit: PAGE_LIMIT, Page: 1 });

  while (url) {
    const body: { items: z.output<S>[]; links?: { rel: string; href: string }[] } =
      parse(schema, await getJson(url), path);
    all.push(...body.items);

    const href: string | undefined = body.links?.find((l) => l.rel === "next")?.href;
    url = href ? new URL(href, BASE) : undefined;
    // De next-link laat soms filters weg (bv. Scope bij open posten): zet ze er opnieuw op,
    // zodat ook ModifiedSince/FromDate/Journal op elke pagina gelden.
    if (url) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && !url.searchParams.has(key)) {
          url.searchParams.set(key, value instanceof Date ? value.toISOString() : String(value));
        }
      }
    }
  }
  return all;
}
