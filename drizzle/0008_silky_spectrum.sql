ALTER TABLE "proposalItems" DROP CONSTRAINT "proposalItems_proposalId_openItemId_pk";--> statement-breakpoint
ALTER TABLE "proposalItems" ALTER COLUMN "openItemId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bookingLines" ADD COLUMN "lineKey" text NOT NULL;--> statement-breakpoint
ALTER TABLE "proposalItems" ADD COLUMN "id" integer PRIMARY KEY NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "proposalItems_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "proposalItems" ADD COLUMN "bookingLineKey" text;--> statement-breakpoint
ALTER TABLE "bookingLines" ADD CONSTRAINT "bookingLines_dossier_lineKey" UNIQUE("dossierId","lineKey");--> statement-breakpoint
ALTER TABLE "proposalItems" ADD CONSTRAINT "proposalItems_proposal_openItem" UNIQUE("proposalId","openItemId");--> statement-breakpoint
ALTER TABLE "proposalItems" ADD CONSTRAINT "proposalItems_proposal_bookingLine" UNIQUE("proposalId","bookingLineKey");--> statement-breakpoint
ALTER TABLE "proposalItems" ADD CONSTRAINT "proposalItems_one_source" CHECK (("proposalItems"."openItemId" IS NULL) <> ("proposalItems"."bookingLineKey" IS NULL));