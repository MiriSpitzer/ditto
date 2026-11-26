import {
  pgTable, pgEnum, integer, bigint, text, boolean, timestamp, uuid, primaryKey, unique,
} from "drizzle-orm/pg-core";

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

// ---------- Sync-status ----------

export type SyncEntity =
  | "accountingPeriods" | "journals" | "ledgers"
  | "customers" | "suppliers" | "bookingTransactions";

export const syncState = pgTable("syncState", {
  dossierId: dossierId(),
  entity: text().$type<SyncEntity>().notNull(),
  modifiedSince: timestamp(tz),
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


export const bookingLines = pgTable("bookingLines", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  dossierId: dossierId(),
  bookingTransactionId: integer().notNull()
    .references(() => bookingTransactions.id, { onDelete: "cascade" }),
  lineNumber: integer().notNull(),
  ledgerSourceId: uuid().notNull(),
  direction: direction().notNull(),
  amountCents: bigint({ mode: "number" }).notNull(),
  partyKind: partyKind(),
  partySourceId: uuid(),
  description: text(),
}, (t) => [unique().on(t.bookingTransactionId, t.lineNumber)]);
