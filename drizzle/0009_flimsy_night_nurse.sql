CREATE TYPE "public"."decidedBy" AS ENUM('code', 'claude');--> statement-breakpoint
CREATE TYPE "public"."llmCallStatus" AS ENUM('ok', 'invalid', 'refusal', 'error');--> statement-breakpoint
CREATE TABLE "llmCalls" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "llmCalls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"runId" integer,
	"dossierId" integer NOT NULL,
	"rule" text NOT NULL,
	"caseKey" text NOT NULL,
	"inputHash" text NOT NULL,
	"promptVersion" text NOT NULL,
	"model" text NOT NULL,
	"servedModel" text,
	"input" jsonb NOT NULL,
	"output" jsonb,
	"status" "llmCallStatus" NOT NULL,
	"error" text,
	"inputTokens" integer,
	"outputTokens" integer,
	"cacheReadTokens" integer,
	"cacheWriteTokens" integer,
	"costMicroUsd" bigint,
	"durationMs" integer,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN "decidedBy" "decidedBy" DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN "llmCallId" integer;--> statement-breakpoint
ALTER TABLE "llmCalls" ADD CONSTRAINT "llmCalls_runId_runs_id_fk" FOREIGN KEY ("runId") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llmCalls" ADD CONSTRAINT "llmCalls_dossierId_dossiers_id_fk" FOREIGN KEY ("dossierId") REFERENCES "public"."dossiers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "llmCalls_inputHash" ON "llmCalls" USING btree ("inputHash");--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_llmCallId_llmCalls_id_fk" FOREIGN KEY ("llmCallId") REFERENCES "public"."llmCalls"("id") ON DELETE no action ON UPDATE no action;