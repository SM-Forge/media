-- The settings table holds exactly one row (id = 1), created with the defaults.
INSERT INTO "settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;
