-- Bankboekingen leegmaken vóór de verplichte kolom bookingLines.lineKey (migratie 0008):
-- bestaande lijnen hebben nog geen lineKey. Ook de cursors per dagboek wissen, zodat de
-- volgende sync alles opnieuw volledig ophaalt uit Adsolut. Er gaat niets verloren dat
-- niet uit Adsolut komt (er verwijzen nog geen voorstellen naar banklijnen).
DELETE FROM "bookingLines";--> statement-breakpoint
DELETE FROM "bookingTransactions";--> statement-breakpoint
DELETE FROM "syncState" WHERE "entity" LIKE 'bookingTransactions:%';
