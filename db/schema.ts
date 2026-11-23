import { pgTable, integer, text, timestamp } from "drizzle-orm/pg-core";

export const dossiers = pgTable("dossiers", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  name: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
});