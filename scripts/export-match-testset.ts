// scripts/export-match-testset.ts
// Maakt per dossier een Markdown-document met de Adsolut-data die de bankmatching nodig heeft,
// plus een prompt, om in de Claude desktop app te vragen welke matches Claude vindt.
// Dat antwoord dient later als referentie om de eigen matching (src/lib/matching) te controleren.
//
// Gebruik:
//   npx tsx --env-file=.env.local scripts/export-match-testset.ts [--months=12]
//
// - Exporteert alle dossiers uit /adm/v1/administrations (de 2 testdossiers).
// - Output: .api-samples/testsets/dossier-<n>.md (gitignored: echte klantdata!).
// - Geen IBAN, adres of btw-nummer in de output (zie GDPR-regel in CLAUDE.md); partijnamen wel,
//   want regel 2 en 3 matchen op naam in de vrije omschrijving.

import fs from "node:fs";
import path from "node:path";
import { configFromEnv, refreshTokens, type AdsolutTokens } from "../src/lib/adsolut/oauth";

const TOKEN_FILE = ".tokens.json";
const OUT_DIR = path.join(".api-samples", "testsets");
const BASE = (process.env.ADSOLUT_API_BASE_URL ?? "https://api.adsolut.com").replace(/\/$/, "");

// ---------- API ----------

let token: AdsolutTokens = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));

async function accessToken(): Promise<string> {
  if (Date.now() > token.expires_at - 60_000) {
    if (!token.refresh_token) throw new Error("Access token vervallen en geen refresh token. Log opnieuw in.");
    token = await refreshTokens(configFromEnv(), token.refresh_token);
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(token, null, 2), { mode: 0o600 });
  }
  return token.access_token;
}

async function get<T>(urlOrPath: string): Promise<T> {
  const url = urlOrPath.startsWith("http") ? urlOrPath : BASE + urlOrPath;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${await accessToken()}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}: ${(await res.text()).slice(0, 500)}`);
  return (await res.json()) as T;
}

type Page<T> = { items: T[]; links?: { rel: string; href: string }[] };

/** Volgt links[rel=next] tot die ontbreekt. */
async function getAll<T>(pathWithQuery: string): Promise<T[]> {
  const sep = pathWithQuery.includes("?") ? "&" : "?";
  let next: string | undefined = `${pathWithQuery}${sep}Limit=100&Page=1`;
  const all: T[] = [];
  while (next) {
    const page: Page<T> = await get<Page<T>>(next);
    all.push(...page.items);
    next = page.links?.find((l) => l.rel === "next")?.href;
  }
  return all;
}

// ---------- Types (alleen de velden die we gebruiken) ----------

type Administration = { id: string; displayName: string; name: string };
type Journal = { id: string; code: string | null; type: string; active: boolean };
type Ledger = { id: string; ledgerNumber: string; descriptionNl: string };
type Period = { id: string; year: number; number: number; startDate: string; endDate: string };
type PartyRef = { id: string; name?: string | null; number?: string | null } | null;
type Currency = { nameNl: string } | null;

type OpenTransaction = {
  identifier: string;
  journal: { code: string | null };
  documentType: string;
  documentDate: string;
  dueDate: string | null;
  documentNumber: string;
  ogm: string | null;
  description: string | null;
  movementType: string;
  totalAmount: number;
  currency: Currency;
  invoiceState: { code: string } | null;
};
type OpenParty = {
  customer: PartyRef;
  supplier: PartyRef;
  balanceAmount: number;
  movementType: string;
  openTransactions: OpenTransaction[];
};

type BookingLine = {
  generalLedger: { id: string };
  amount: number;
  customer: PartyRef;
  supplier: PartyRef;
  currency: Currency;
  lineType: string;
  description: string | null;
};
type BookingTransaction = {
  journal: { code: string | null };
  accountingPeriod: { year: number };
  documentDate: string;
  documentNumber: string;
  lines: BookingLine[];
};

// ---------- Formattering ----------

/** Bedrag (positieve double) → string in euro met punt als decimaalteken, via integer centen. */
function eur(x: number): string {
  const cents = Math.round(x * 100);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Maakt vrije tekst veilig voor een Markdown-tabelcel. */
function cell(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

function table(headers: string[], rows: string[][]): string {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ].join("\n");
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const cur = (c: Currency) => (c && c.nameNl !== "Euro" ? ` ${c.nameNl}` : "");

/** Huidige reguliere periode (nummer 1–97); anders de laatste reguliere periode. */
function currentPeriod(periods: Period[]): Period {
  const today = new Date().toISOString().slice(0, 10);
  const regular = periods.filter((p) => p.number >= 1 && p.number <= 97);
  const hit = regular.find((p) => p.startDate.slice(0, 10) <= today && today <= p.endDate.slice(0, 10));
  if (hit) return hit;
  const last = regular.sort((a, b) => a.endDate.localeCompare(b.endDate)).at(-1);
  if (!last) throw new Error("Geen reguliere periode gevonden voor openstaande posten.");
  return last;
}

// ---------- Prompt ----------

function prompt(dossierLabel: string, fromDate: string, period: Period): string {
  return `# Bankmatching-testset: ${dossierLabel}

## Opdracht voor Claude

Je bent een ervaren Belgische boekhouder. Hieronder staat data uit het boekhoudpakket Adsolut voor één dossier:
de **openstaande posten** (niet-afgepunte klant- en leveranciersposten, stand periode ${period.year}/${period.number})
en de **banklijnen op klasse 6 en wachtrekening 499** uit de financiële dagboeken (vanaf ${fromDate}).

Zoek alle betalingen en facturen die bij elkaar horen maar nog niet afgepunt zijn, volgens deze drie regels:

1. **Open betaling ↔ open factuur.** Een open post van type \`Payment\` en een open \`Invoice\`/\`CreditNote\` van **dezelfde partij**,
   met hetzelfde bedrag (of een som van facturen), een overeenkomende \`ogm\` of documentnummer in de omschrijving,
   en een plausibele datum. Ook deelbetalingen, één betaling voor meerdere facturen en kleine verschillen (korting, bankkosten).
2. **Betaling rechtstreeks in kosten.** Een banklijn op een rekening van klasse 6 (zonder partij), terwijl er een open
   aankoopfactuur is met hetzelfde bedrag bij een leverancier wiens naam (of een herkenbare variant, bv. \`COLRUYT 1234 HALLE\`
   ↔ "Colruyt Group NV") in de omschrijving van de banklijn voorkomt. Voorstel: via de leverancier boeken en afpunten.
3. **Wachtrekening (499).** Per banklijn op 499: zoek een open factuur op bedrag, \`ogm\`/documentnummer in de omschrijving en naam.
   Geen overtuigende match → "vragen aan klant".

Regels voor je antwoord:
- Gebruik **uitsluitend** de referenties uit de tabellen (kolom \`ref\` / \`identifier\`). Verzin niets.
- Bedragen staan in euro met een punt als decimaalteken. Kolom \`D/C\` = debet/credit.
  Bij klanten is een factuur debet en een betaling credit; bij leveranciers omgekeerd.
- Bij twijfel: zeg "onzeker" en leg uit waarom.
- Verschillen kleiner dan €1 mag je negeren.

Geef je antwoord als **één tabel** met deze kolommen, gesorteerd op regel en dan op zekerheid:

| regel | partij | betaling (ref) | factuur/facturen (identifier) | bedrag betaling | bedrag factuur | verschil | zekerheid (hoog/middel/laag/onzeker) | reden | boekingsinstructie |

Geef daaronder apart:
- de 499-lijnen zonder match ("vragen aan klant"), met ref, datum, bedrag en omschrijving;
- een korte telling: aantal voorstellen per regel en per zekerheidsniveau.
`;
}

// ---------- Export per dossier ----------

async function exportDossier(adm: Administration, n: number, fromDate: string) {
  const a = `/acc/v1/adm/${adm.id}`;
  console.log(`\n▶ Dossier ${n}: ophalen...`);

  const [journals, ledgers, periods] = await Promise.all([
    getAll<Journal>(`${a}/journals`),
    getAll<Ledger>(`${a}/ledgers`),
    get<Period[]>(`${a}/opentransactions/accountingperiods`),
  ]);
  const ledgerById = new Map(ledgers.map((l) => [l.id, l]));
  const period = currentPeriod(periods);

  // Openstaande posten (klanten + leveranciers)
  const openParties = await getAll<OpenParty>(`${a}/opentransactions/page?Period=${period.id}&Scope=All`);
  console.log(`  openstaande posten: ${openParties.length} partijen`);

  // Banklijnen op klasse 6 en 499 uit de financiële dagboeken
  const financial = journals.filter((j) => j.type === "Financial");
  const bankRows: string[][] = [];
  for (const j of financial) {
    const bookings = await getAll<BookingTransaction>(`${a}/bookingtransactions?Journal=${j.id}&FromDate=${fromDate}`);
    for (const b of bookings) {
      b.lines.forEach((l, i) => {
        const ledger = ledgerById.get(l.generalLedger.id);
        const nr = ledger?.ledgerNumber ?? "";
        if (Math.round(l.amount * 100) === 0) return; // 0-lijnen negeren
        if (!(nr.startsWith("6") || nr.startsWith("499"))) return;
        const party = l.customer ?? l.supplier;
        bankRows.push([
          `${b.accountingPeriod.year}_${b.journal.code ?? j.code ?? "?"}_${b.documentNumber}_L${i}`,
          day(b.documentDate),
          b.journal.code ?? j.code ?? "",
          nr,
          ledger?.descriptionNl ?? "",
          l.lineType === "Debit" ? "D" : "C",
          eur(l.amount) + cur(l.currency),
          party ? `${party.name ?? ""} (${l.customer ? "klant" : "leverancier"})` : "",
          l.description ?? "",
        ]);
      });
    }
    console.log(`  dagboek ${j.code}: ${bookings.length} uittreksels`);
  }
  bankRows.sort((x, y) => x[1].localeCompare(y[1]));

  // Openstaande posten: één rij per post, partij als eerste kolom
  const openRows: string[][] = [];
  let openCount = 0;
  const sortedParties = [...openParties].sort((x, y) =>
    ((x.customer ?? x.supplier)?.name ?? "").localeCompare((y.customer ?? y.supplier)?.name ?? ""),
  );
  for (const p of sortedParties) {
    const party = p.customer ?? p.supplier;
    const kind = p.customer ? "klant" : "leverancier";
    for (const t of p.openTransactions) {
      openCount++;
      openRows.push([
        t.identifier,
        `${party?.name ?? "?"} [${kind} ${party?.number ?? party?.id.slice(0, 8) ?? ""}]`,
        t.documentType,
        t.journal.code ?? "",
        day(t.documentDate),
        day(t.dueDate),
        t.documentNumber,
        t.ogm ?? "",
        t.movementType === "Debet" ? "D" : "C",
        eur(t.totalAmount) + cur(t.currency),
        t.invoiceState?.code ?? "",
        t.description ?? "",
      ]);
    }
  }

  const label = `Testdossier ${n} (${adm.displayName || adm.name})`;
  const md = [
    prompt(label, fromDate, period),
    `## Openstaande posten (${openCount} posten, ${openParties.length} partijen)\n`,
    table(
      ["identifier", "partij", "type", "dagboek", "datum", "vervaldag", "docnr", "ogm", "D/C", "bedrag", "status", "omschrijving"],
      openRows,
    ),
    `\n## Banklijnen op klasse 6 en 499 (${bankRows.length} lijnen, vanaf ${fromDate})\n`,
    table(["ref", "datum", "dagboek", "rekening", "rekeningnaam", "D/C", "bedrag", "partij", "omschrijving"], bankRows),
    "",
  ].join("\n");

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `dossier-${n}.md`);
  fs.writeFileSync(file, md);
  console.log(`✔ ${file}: ${openCount} open posten, ${bankRows.length} banklijnen, ${(md.length / 1024).toFixed(0)} KB`);
}

async function main() {
  const monthsArg = process.argv.find((a) => a.startsWith("--months="));
  const months = monthsArg ? Number(monthsArg.split("=")[1]) : 12;
  if (!Number.isInteger(months) || months < 1) throw new Error("--months moet een positief geheel getal zijn.");
  const from = new Date();
  from.setUTCMonth(from.getUTCMonth() - months);
  const fromDate = from.toISOString().slice(0, 10);

  const adms = await get<Administration[]>("/adm/v1/administrations");
  for (const [i, adm] of adms.entries()) await exportDossier(adm, i + 1, fromDate);
}

main().catch((e) => {
  console.error("✖", (e as Error).message);
  process.exit(1);
});
