CREATE TYPE "public"."proposalKind" AS ENUM('proposal', 'doubt');--> statement-breakpoint
CREATE TABLE "proposalItems" (
	"proposalId" integer NOT NULL,
	"openItemId" integer NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "proposalItems_proposalId_openItemId_pk" PRIMARY KEY("proposalId","openItemId")
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "proposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"rule" text NOT NULL,
	"kind" "proposalKind" NOT NULL,
	"partyKind" "partyKind" NOT NULL,
	"partySourceId" uuid NOT NULL,
	"differenceCents" bigint NOT NULL,
	"score" integer NOT NULL,
	"scoreDetails" jsonb NOT NULL,
	"reason" text NOT NULL,
	"instruction" text NOT NULL,
	"firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp with time zone NOT NULL,
	"lastRunId" integer NOT NULL,
	"resolvedAt" timestamp with time zone,
	CONSTRAINT "proposals_fingerprint_unique" UNIQUE("fingerprint")
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "settings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dossierId" integer,
	"daysBefore" integer,
	"daysAfter" integer,
	"maxDifferenceCents" integer,
	"highThreshold" integer,
	"lowThreshold" integer,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_dossier" UNIQUE NULLS NOT DISTINCT("dossierId"),
	CONSTRAINT "settings_default_complete" CHECK ("settings"."dossierId" IS NOT NULL OR (
    "settings"."daysBefore" IS NOT NULL AND "settings"."daysAfter" IS NOT NULL AND "settings"."maxDifferenceCents" IS NOT NULL
    AND "settings"."highThreshold" IS NOT NULL AND "settings"."lowThreshold" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "proposalItems" ADD CONSTRAINT "proposalItems_proposalId_proposals_id_fk" FOREIGN KEY ("proposalId") REFERENCES "public"."proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposalItems" ADD CONSTRAINT "proposalItems_openItemId_openItems_id_fk" FOREIGN KEY ("openItemId") REFERENCES "public"."openItems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_lastRunId_runs_id_fk" FOREIGN KEY ("lastRunId") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;