import {
  pgTable, pgEnum, integer, bigint, text, boolean, timestamp, uuid, jsonb, primaryKey, unique, uniqueIndex, check, index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const tz = { withTimezone: true } as const;
const syncedAt = () => timestamp(tz).defaultNow().notNull();
const dossierId = () =>
  integer().notNull().references(() => dossiers.id, { onDelete: "cascade" });

export const partyKind = pgEnum("partyKind", ["customer", "supplier"]);
export const direction = pgEnum("direction", ["debit", "credit"]);

// ---------- Verantwoordelijken en dossiers ----------

export const responsibles = pgTable("responsibles", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  name: text().notNull(),
  email: text().notNull().unique(),
  createdAt: timestamp(tz).defaultNow().notNull(),
});

export const dossiers = pgTable("dossiers", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  sourceId: uuid().notNull().unique(),
  name: text().notNull(),
  responsibleId: integer()
    .references(() => responsibles.id, { onDelete: "set null" }),
  syncEnabled: boolean().default(false).notNull(),
  createdAt: timestamp(tz).defaultNow().notNull(),
  syncedAt: syncedAt(),
});

// ---------- Runs (log + lock) ----------

// partial = minstens één dossier mislukt; failed = de hele run mislukt of afgebroken.
export const runStatus = pgEnum("runStatus", ["running", "succeeded", "partial", "failed"]);

export const runs = pgTable("runs", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  status: runStatus().notNull(),
  trigger: text().$type<"cron" | "script" | "dashboard">().notNull(),
  startedAt: timestamp(tz).defaultNow().notNull(),
  finishedAt: timestamp(tz),
  report: jsonb(), // enkel dossier-id's en aantallen, geen klantdata
  error: text(),
}, (t) => [
  // Lock: Postgres weigert een tweede rij met status 'running'.
  uniqueIndex("runs_one_running").on(t.status).where(sql`${t.status} = 'running'`),
]);

// ---------- Sync-status ----------

export type SyncEntity =
  | "accountingPeriods" | "journals" | "ledgers"
  | "customers" | "suppliers"
  | `bookingTransactions:${string}`; // cursor per financieel dagboek (journal sourceId)

export const syncState = pgTable("syncState", {
  dossierId: dossierId(),
  entity: text().$type<SyncEntity>().notNull(),
  modifiedSince: timestamp(tz),
  lastFullSyncAt: timestamp(tz), // laatste volledige sync (voor de wekelijkse controle op verwijderingen)
  updatedAt: timestamp(tz).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.dossierId, t.entity] })]);

// ---------- Structuur ----------

export const accountingPeriods = pgTable("accountingPeriods", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  sourceId: uuid().notNull(),
  year: integer().notNull(),
  number: integer().notNull(),
  startDate: timestamp(tz).notNull(),
  endDate: timestamp(tz).notNull(),
  sourceLastModified: timestamp(tz).notNull(),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.sourceId)]);

export const journals = pgTable("journals", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  sourceId: uuid().notNull(),
  code: text(),
  type: text().$type<"Financial" | "Sales" | "Purchases" | "Divers">().notNull(),
  active: boolean().notNull(),
  iban: text(),
  ledgerSourceIds: uuid().array().notNull(),
  sourceLastModified: timestamp(tz).notNull(),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.sourceId)]);

export const ledgers = pgTable("ledgers", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  sourceId: uuid().notNull(),
  ledgerNumber: text().notNull(),
  description: text(),
  sourceLastModified: timestamp(tz).notNull(),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.sourceId)]);

export const parties = pgTable("parties", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  kind: partyKind().notNull(),
  sourceId: uuid().notNull(),
  name: text().notNull(),
  vatNumber: text(),
  sourceLastModified: timestamp(tz).notNull(),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.kind, t.sourceId)]);

// ---------- Openstaande posten (volledige snapshot per run) ----------

export const openItems = pgTable("openItems", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  sourceId: uuid().notNull(),
  identifier: text().notNull(),
  partyKind: partyKind().notNull(),
  partySourceId: uuid().notNull(),
  journalSourceId: uuid().notNull(),
  journalCode: text(),
  documentType: text().$type<"Invoice" | "CreditNote" | "Payment" | "Miscellaneous">().notNull(),
  documentNumber: text().notNull(),
  documentDate: timestamp(tz).notNull(),
  dueDate: timestamp(tz),
  ogm: text(),
  description: text(),
  direction: direction().notNull(),
  amountCents: bigint({ mode: "number" }).notNull(),
  currency: text(),
  invoiceStateCode: text(),
  matchReference: text(),
  firstSeenAt: timestamp(tz).defaultNow().notNull(),
  lastSeenAt: timestamp(tz).notNull(),
  closedAt: timestamp(tz),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.sourceId)]);

// ---------- Boekingen (enkel financiële dagboeken) ----------

export const bookingTransactions = pgTable("bookingTransactions", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  sourceId: uuid().notNull(),
  year: integer().notNull(),
  journalSourceId: uuid().notNull(),
  journalCode: text(),
  documentNumber: text().notNull(),
  documentDate: timestamp(tz).notNull(),
  sourceLastModified: timestamp(tz).notNull(),
  syncedAt: syncedAt(),
}, (t) => [unique().on(t.dossierId, t.sourceId)]);

// Lijnen hebben geen eigen id in de API: bij elke wijziging van het uittreksel
// worden de lijnen verwijderd en opnieuw ingevoegd (in één transactie).
export const bookingLines = pgTable("bookingLines", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(), // wijzigt bij elke sync van het uittreksel
  dossierId: dossierId(),
  bookingTransactionId: integer().notNull()
    .references(() => bookingTransactions.id, { onDelete: "cascade" }),
  lineNumber: integer().notNull(), // positie in lines[]: verschuift als Adsolut een lijn toevoegt of verwijdert
  // Vaste sleutel op inhoud: uittreksel # rekening # richting # bedrag # hash(omschrijving) # volgnummer.
  // Blijft gelijk als andere lijnen wijzigen; verdwijnt als deze lijn omgeboekt of aangepast wordt.
  lineKey: text().notNull(),
  ledgerSourceId: uuid().notNull(),
  direction: direction().notNull(),
  amountCents: bigint({ mode: "number" }).notNull(),
  partyKind: partyKind(),
  partySourceId: uuid(),
  description: text(),
}, (t) => [
  unique().on(t.bookingTransactionId, t.lineNumber),
  unique("bookingLines_dossier_lineKey").on(t.dossierId, t.lineKey),
]);

// ---------- Instellingen (drempels per dossier) ----------

export const settings = pgTable("settings", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: integer().references(() => dossiers.id, { onDelete: "cascade" }), // null = default-rij
  // null in een dossier-rij = de waarde van de default-rij gebruiken
  daysBefore: integer(),          // factuur tot zoveel dagen vóór de betaling
  daysAfter: integer(),           // factuur tot zoveel dagen ná de betaling (vooruitbetaling)
  maxDifferenceCents: integer(),  // groter verschil = geen kandidaat
  highThreshold: integer(),       // score ≥ high → voorstel
  lowThreshold: integer(),        // score < low → weg; daartussen → twijfel
  updatedAt: timestamp(tz).defaultNow().notNull(),
}, (t) => [
  // Eén rij per dossier, en maar één default-rij (NULL telt als gelijk).
  unique("settings_dossier").on(t.dossierId).nullsNotDistinct(),
  // De default-rij moet volledig ingevuld zijn.
  check("settings_default_complete", sql`${t.dossierId} IS NOT NULL OR (
    ${t.daysBefore} IS NOT NULL AND ${t.daysAfter} IS NOT NULL AND ${t.maxDifferenceCents} IS NOT NULL
    AND ${t.highThreshold} IS NOT NULL AND ${t.lowThreshold} IS NOT NULL)`),
]);

// ---------- Claude-calls (log + cache) ----------

export type MatchRule = "openPayments" | "paymentInCosts" | "suspenseAccount";

export const llmCallStatus = pgEnum("llmCallStatus", [
  "ok",      // geldig antwoord (Claude koos een kandidaat of null)
  "invalid", // antwoord voldeed niet aan het schema of de validatie in code
  "refusal", // Claude weigerde (ook na de fallback)
  "error",   // API-fout (netwerk, 5xx, limiet of tegoed op)
]);

// Elke Claude-call (harde regel 7) en tegelijk de cache: vóór een call zoekt Ditto het laatste
// "ok"-antwoord met dezelfde inputHash. Mislukte calls worden gelogd maar niet hergebruikt.
export const llmCalls = pgTable("llmCalls", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  runId: integer().references(() => runs.id),     // null bij een testscript buiten de nachtelijke run
  dossierId: dossierId(),
  rule: text().$type<MatchRule>().notNull(),
  caseKey: text().notNull(),       // het anker: sourceId van de betaling of "line:<lineKey>"
  inputHash: text().notNull(),     // sha256(promptVersion + model + gefilterde input)
  promptVersion: text().notNull(), // nieuwe prompt = nieuwe hash = oude antwoorden niet hergebruiken
  model: text().notNull(),         // gevraagd model
  servedModel: text(),             // model dat antwoordde (kan een fallback zijn)
  input: jsonb().notNull(),        // wat naar Claude ging (al gefilterd: geen IBAN e.d.)
  output: jsonb(),                 // { choice, confidence, reason } na schema-controle
  status: llmCallStatus().notNull(),
  error: text(),
  inputTokens: integer(),
  outputTokens: integer(),
  cacheReadTokens: integer(),
  cacheWriteTokens: integer(),
  costMicroUsd: bigint({ mode: "number" }), // geschatte kost in miljoenste dollar (geen floats)
  durationMs: integer(),
  createdAt: timestamp(tz).defaultNow().notNull(),
}, (t) => [
  index("llmCalls_inputHash").on(t.inputHash),
]);

// ---------- Matchingvoorstellen ----------

// rejected = twijfel die Claude afwees (geen kandidaat): bewaard, niet op het dashboard.
export const proposalKind = pgEnum("proposalKind", ["proposal", "doubt", "rejected"]);
export const decidedBy = pgEnum("decidedBy", ["code", "claude"]);

export const proposals = pgTable("proposals", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  fingerprint: text().notNull().unique(), // hash(regel + dossier + gesorteerde sourceId's)
  rule: text().$type<MatchRule>().notNull(),
  kind: proposalKind().notNull(),       // na triage en Claude-stap: voorstel, twijfel of afgewezen
  partyKind: partyKind().notNull(),
  partySourceId: uuid().notNull(),
  differenceCents: bigint({ mode: "number" }).notNull(), // som met teken; 0 = sluit exact
  score: integer().notNull(),
  scoreDetails: jsonb().$type<{ criterion: string; points: number }[]>().notNull(),
  reason: text().notNull(),             // leesbaar: "bedrag exact, factuurnummer in omschrijving"
  instruction: text().notNull(),        // wat de inputter in Adsolut moet doen
  firstSeenAt: timestamp(tz).defaultNow().notNull(),
  lastSeenAt: timestamp(tz).notNull(),
  lastRunId: integer().notNull().references(() => runs.id),
  resolvedAt: timestamp(tz),            // alle posten afgepunt in Adsolut (closedAt)
  decidedBy: decidedBy().default("code").notNull(), // "claude" = twijfel die Claude tot voorstel maakte
  llmCallId: integer().references(() => llmCalls.id), // de call die over dit voorstel besliste (ook bij twijfel)
});

// Elke rij is ofwel een open post (regel 1, en de factuurkant van regels 2 en 3),
// ofwel een banklijn (regels 2 en 3). Een banklijn heeft geen vast id: we verwijzen via
// bookingLines.lineKey, zonder foreign key (lijnen worden bij elke sync vervangen).
export const proposalItems = pgTable("proposalItems", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  proposalId: integer().notNull().references(() => proposals.id, { onDelete: "cascade" }),
  openItemId: integer().references(() => openItems.id),
  bookingLineKey: text(),
  role: text().$type<"payment" | "invoice" | "bankLine">().notNull(), // creditnota telt als "invoice"
}, (t) => [
  unique("proposalItems_proposal_openItem").on(t.proposalId, t.openItemId),
  unique("proposalItems_proposal_bookingLine").on(t.proposalId, t.bookingLineKey),
  check("proposalItems_one_source", sql`(${t.openItemId} IS NULL) <> (${t.bookingLineKey} IS NULL)`),
]);

// ---------- Feedback ----------

// Elke klik op ✓/✗ is een nieuwe rij; de laatste rij per fingerprint geldt. Er wordt nooit iets
// overschreven, zodat de tabel meteen de log is (harde regel 7). "cleared" = tweede klik op dezelfde knop.
export const feedbackVerdict = pgEnum("feedbackVerdict", ["correct", "incorrect", "cleared"]);

export const proposalFeedback = pgTable("proposalFeedback", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  fingerprint: text().notNull(),        // proposals.fingerprint: blijft gelden over runs heen
  verdict: feedbackVerdict().notNull(),
  accessLinkId: integer(),              // welke link (stap 7); leeg tijdens de pilot
  createdAt: timestamp(tz).defaultNow().notNull(),
}, (t) => [
  index("proposalFeedback_fingerprint").on(t.fingerprint, t.createdAt),
]);
