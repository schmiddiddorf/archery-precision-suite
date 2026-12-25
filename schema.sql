-- Material-Datenbank (Einsendungen von /materialdaten). Anlegen/aktualisieren:
--   npx wrangler d1 execute aps-material --remote --file schema.sql
-- orig = Werte wie eingesandt (JSON {Feld: Wert}, nie verändert), edit = eigene Korrekturen (JSON, "" = Feld entfernt).
-- Keine IP-Adresse, kein Name, keine E-Mail.
CREATE TABLE IF NOT EXISTS sub (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,            -- Eingang, ms seit 1970
  fmt    TEXT NOT NULL,               -- z. B. APS-MD-1
  lang   TEXT NOT NULL DEFAULT 'de',
  src    TEXT NOT NULL DEFAULT 'web', -- web | import
  orig   TEXT NOT NULL,
  edit   TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'neu', -- neu | ok | ex
  note   TEXT NOT NULL DEFAULT '',
  hash   TEXT NOT NULL DEFAULT ''     -- gleicher Inhalt = gleicher Wert (Doppelte erkennen)
);
CREATE INDEX IF NOT EXISTS sub_ts ON sub(ts);
