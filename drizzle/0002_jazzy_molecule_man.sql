CREATE TYPE "public"."direction" AS ENUM('debit', 'credit');--> statement-breakpoint
CREATE TYPE "public"."partyKind" AS ENUM('customer', 'supplier');--> statement-breakpoint
CREATE TABLE "accountingPeriods" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "accountingPeriods_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"sourceId" uuid NOT NULL,
	"year" integer NOT NULL,
	"number" integer NOT NULL,
	"startDate" timestamp with time zone NOT NULL,
	"endDate" timestamp with time zone NOT NULL,
	"sourceLastModified" timestamp with time zone NOT NULL,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accountingPeriods_dossierId_sourceId_unique" UNIQUE("dossierId","sourceId")
);
--> statement-breakpoint
CREATE TABLE "bookingLines" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bookingLines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"bookingTransactionId" integer NOT NULL,
	"lineNumber" integer NOT NULL,
	"ledgerSourceId" uuid NOT NULL,
	"direction" "direction" NOT NULL,
	"amountCents" bigint NOT NULL,
	"partyKind" "partyKind",
	"partySourceId" uuid,
	"description" text,
	CONSTRAINT "bookingLines_bookingTransactionId_lineNumber_unique" UNIQUE("bookingTransactionId","lineNumber")
);
--> statement-breakpoint
CREATE TABLE "bookingTransactions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bookingTransactions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"sourceId" uuid NOT NULL,
	"year" integer NOT NULL,
	"journalSourceId" uuid NOT NULL,
	"journalCode" text,
	"documentNumber" text NOT NULL,
	"documentDate" timestamp with time zone NOT NULL,
	"sourceLastModified" timestamp with time zone NOT NULL,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookingTransactions_dossierId_sourceId_unique" UNIQUE("dossierId","sourceId")
);
--> statement-breakpoint
CREATE TABLE "journals" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"sourceId" uuid NOT NULL,
	"code" text,
	"type" text NOT NULL,
	"active" boolean NOT NULL,
	"iban" text,
	"ledgerSourceIds" uuid[] NOT NULL,
	"sourceLastModified" timestamp with time zone NOT NULL,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journals_dossierId_sourceId_unique" UNIQUE("dossierId","sourceId")
);
--> statement-breakpoint
CREATE TABLE "ledgers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledgers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"sourceId" uuid NOT NULL,
	"ledgerNumber" text NOT NULL,
	"description" text,
	"sourceLastModified" timestamp with time zone NOT NULL,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledgers_dossierId_sourceId_unique" UNIQUE("dossierId","sourceId")
);
--> statement-breakpoint
CREATE TABLE "openItems" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "openItems_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"sourceId" uuid NOT NULL,
	"identifier" text NOT NULL,
	"partyKind" "partyKind" NOT NULL,
	"partySourceId" uuid NOT NULL,
	"journalSourceId" uuid NOT NULL,
	"journalCode" text,
	"documentType" text NOT NULL,
	"documentNumber" text NOT NULL,
	"documentDate" timestamp with time zone NOT NULL,
	"dueDate" timestamp with time zone,
	"ogm" text,
	"description" text,
	"direction" "direction" NOT NULL,
	"amountCents" bigint NOT NULL,
	"currency" text,
	"invoiceStateCode" text,
	"matchReference" text,
	"firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp with time zone NOT NULL,
	"closedAt" timestamp with time zone,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "openItems_dossierId_sourceId_unique" UNIQUE("dossierId","sourceId")
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "parties_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"kind" "partyKind" NOT NULL,
	"sourceId" uuid NOT NULL,
	"name" text NOT NULL,
	"vatNumber" text,
	"sourceLastModified" timestamp with time zone NOT NULL,
	"syncedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parties_dossierId_kind_sourceId_unique" UNIQUE("dossierId","kind","sourceId")
);
--> statement-breakpoint
CREATE TABLE "responsibles" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "responsibles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"email" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "responsibles_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "syncState" (
	"dossierId" integer NOT NULL,
	"entity" text NOT NULL,
	"modifiedSince" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "syncState_dossierId_entity_pk" PRIMARY KEY("dossierId","entity")
);
--> statement-breakpoint
ALTER TABLE "dossiers" ADD COLUMN "sourceId" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "dossiers" ADD COLUMN "responsibleId" integer;--> statement-breakpoint
ALTER TABLE "dossiers" ADD COLUMN "syncEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dossiers" ADD COLUMN "syncedAt" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "accountingPeriods" ADD CONSTRAINT "accountingPeriods_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookingLines" ADD CONSTRAINT "bookingLines_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookingLines" ADD CONSTRAINT "bookingLines_bookingTransactionId_bookingTransactions_id_fk" FOREIGN KEY ("bookingTransactionId") REFERENCES "public"."bookingTransactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookingTransactions" ADD CONSTRAINT "bookingTransactions_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledgers" ADD CONSTRAINT "ledgers_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "openItems" ADD CONSTRAINT "openItems_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "syncState" ADD CONSTRAINT "syncState_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dossiers" ADD CONSTRAINT "dossiers_responsibleId_responsibles_id_fk" FOREIGN KEY ("responsibleId") REFERENCES "public"."responsibles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dossiers" ADD CONSTRAINT "dossiers_sourceId_unique" UNIQUE("sourceId");