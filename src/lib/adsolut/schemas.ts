// src/lib/adsolut/schemas.ts
// Zod-schema's voor de Adsolut-responses: validatie aan de rand, voor iets de database in gaat.
// Alleen de velden die we opslaan; zod laat onbekende velden (adres, IBAN, ...) standaard weg.
// Normalisatie gebeurt hier: datums → Date (UTC), bedragen → eurocent, Debet/Debit → debit.

import { z } from "zod";

// ---------- Bouwstenen ----------

// z.guid() i.p.v. z.uuid(): we eisen geen RFC-versiebits, Adsolut-id's zijn niet gegarandeerd v4.
const id = z.guid();

/** "YYYY-MM-DD" → middernacht UTC; datum-tijd met offset → dat moment; zonder offset → als UTC gelezen. */
const apiDate = z.string().transform((s, ctx) => {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z`
    : /([zZ]|[+-]\d{2}:\d{2})$/.test(s) ? s
    : `${s}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    ctx.addIssue({ code: "custom", message: `Ongeldige datum: ${s}` });
    return z.NEVER;
  }
  return d;
});

/** Bedrag als double in euro → integer in eurocent. */
const cents = z.number().transform((x) => Math.round(x * 100));

const partyRef = z.object({ id, name: z.string().nullish() });

const ref = z.object({ id });
const journalRef = z.object({ id, code: z.string().nullable() });

const link = z.object({ rel: z.string(), href: z.string() });

/** Gepagineerde response: volg `links[rel=next]` tot die ontbreekt. */
export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), links: z.array(link).optional() });

// ---------- Dossiers en structuur ----------

export const administration = z.object({
  id,
  displayName: z.string().nullish(),
  name: z.string().nullish(),
});
export const administrations = z.array(administration); // geen paginering

export const accountingPeriod = z.object({
  id,
  year: z.number().int(),
  number: z.number().int(),
  startDate: apiDate,
  endDate: apiDate,
  lastModified: apiDate,
});

export const journal = z.object({
  id,
  code: z.string().nullable(),
  type: z.enum(["Financial", "Sales", "Purchases", "Divers"]),
  active: z.boolean(),
  iban: z.string().nullish(),
  generalLedgers: z.array(ref), // bank/kas + wachtrekening, volgorde niet vast
  lastModified: apiDate,
});

export const ledger = z.object({
  id,
  ledgerNumber: z.string(),
  descriptionNl: z.string().nullish(),
  lastModified: apiDate,
});

/** Klant of leverancier (zelfde vorm). */
export const party = z.object({
  id,
  name: z.string(),
  vatNumber: z.string().nullish(),
  lastModified: apiDate,
});

// ---------- Openstaande posten ----------

export const openTransaction = z.object({
  id,
  identifier: z.string(), // jaar_dagboek_docnr_volgnr
  journal: journalRef,
  documentType: z.enum(["Invoice", "CreditNote", "Payment", "Miscellaneous"]),
  documentNumber: z.string(),
  documentDate: apiDate,
  dueDate: apiDate.nullable(),
  ogm: z.string().nullish(),
  description: z.string().nullish(),
  movementType: z.enum(["Debet", "Credit"]).transform((v) => (v === "Debet" ? "debit" : "credit")),
  totalAmount: cents,
  currency: z.object({ nameNl: z.string().nullish() }).nullish(),
  invoiceState: z.object({ code: z.string() }).nullish(), // opzoektabel niet volledig (bv. ON)
  matchReference: z.string().nullish(),
});

/** Eén item per partij, met haar openstaande posten. */
export const openTransactionParty = z
  .object({
    customer: partyRef.nullish(),
    supplier: partyRef.nullish(),
    openTransactions: z.array(openTransaction),
  })
  .refine((p) => !p.customer !== !p.supplier, "Precies één van customer/supplier verwacht");

export const openTransactionPeriods = z.array(accountingPeriod); // geen paginering

// ---------- Boekingen (financiële dagboeken) ----------

export const bookingLine = z.object({
  generalLedger: ref,
  amount: cents,
  lineType: z.enum(["Debit", "Credit"]).transform((v) => (v === "Debit" ? "debit" : "credit")),
  customer: partyRef.nullish(),
  supplier: partyRef.nullish(),
  description: z.string().nullish(),
});

export const bookingTransaction = z.object({
  id,
  accountingPeriod: z.object({ year: z.number().int() }),
  journal: journalRef,
  documentNumber: z.string(), // uittrekselnummer
  documentDate: apiDate,
  lines: z.array(bookingLine),
  lastModified: apiDate,
});

// ---------- Types (afgeleid, na validatie en normalisatie) ----------

export type Administration = z.output<typeof administration>;
export type AccountingPeriod = z.output<typeof accountingPeriod>;
export type Journal = z.output<typeof journal>;
export type Ledger = z.output<typeof ledger>;
export type Party = z.output<typeof party>;
export type OpenTransaction = z.output<typeof openTransaction>;
export type OpenTransactionParty = z.output<typeof openTransactionParty>;
export type BookingTransaction = z.output<typeof bookingTransaction>;
export type BookingLine = z.output<typeof bookingLine>;
