-- Default-rij voor de matching-instellingen (dossierId = NULL).
-- Startwaarden voor de pilot; highThreshold/lowThreshold worden bijgesteld op de testdata.
INSERT INTO "settings" ("dossierId", "daysBefore", "daysAfter", "maxDifferenceCents", "highThreshold", "lowThreshold")
VALUES (NULL, 365, 30, 100, 80, 40);
