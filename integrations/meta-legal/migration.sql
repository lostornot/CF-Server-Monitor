-- Run once, only if PRAGMA table_info(servers) does not already contain meta_legal.
ALTER TABLE servers ADD COLUMN meta_legal TEXT DEFAULT NULL;
