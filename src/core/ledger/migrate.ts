import type { DatabaseSync } from "node:sqlite";

const MIGRATION_V1 = `
CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  text TEXT NOT NULL,
  utc_ts TEXT NOT NULL,
  tz TEXT NOT NULL,
  local_date TEXT NOT NULL,
  intent TEXT CHECK (
    intent IS NULL OR intent IN ('fresh', 'recall', 'recheck', 'followup', 'chat', 'meta')
  ),
  seeded INTEGER NOT NULL CHECK (seeded IN (0, 1))
);

CREATE INDEX turns_thread_local_date ON turns (thread_id, local_date);

CREATE TABLE claims (
  id INTEGER PRIMARY KEY,
  turn_id INTEGER NOT NULL REFERENCES turns (id),
  entity TEXT NOT NULL,
  attribute TEXT NOT NULL,
  value TEXT NOT NULL,
  unit TEXT,
  quote TEXT,
  source_url TEXT,
  source_domain TEXT,
  first_party INTEGER NOT NULL DEFAULT 0 CHECK (first_party IN (0, 1)),
  observed_at TEXT NOT NULL,
  volatility TEXT NOT NULL DEFAULT 'release',
  trust_s INTEGER,
  shelf_s INTEGER,
  evidence_hash TEXT,
  evidence_norm TEXT,
  etag TEXT,
  last_modified TEXT,
  status TEXT NOT NULL DEFAULT 'recorded'
);

CREATE INDEX claims_turn_id ON claims (turn_id);

CREATE TABLE probes (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims (id),
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  http_status INTEGER,
  hash TEXT,
  verdict TEXT,
  note TEXT
);

CREATE TABLE search_cache (
  key TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE usage (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, model, day)
);

CREATE TABLE entities (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('user', 'web'))
);

CREATE VIRTUAL TABLE turns_fts USING fts5 (
  text,
  content = 'turns',
  content_rowid = 'id'
);

CREATE VIRTUAL TABLE claims_fts USING fts5 (
  entity,
  attribute,
  value,
  quote,
  content = 'claims',
  content_rowid = 'id'
);

CREATE TRIGGER turns_ai AFTER INSERT ON turns BEGIN
  INSERT INTO turns_fts (rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER turns_ad AFTER DELETE ON turns BEGIN
  INSERT INTO turns_fts (turns_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER turns_au AFTER UPDATE ON turns BEGIN
  INSERT INTO turns_fts (turns_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO turns_fts (rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER claims_ai AFTER INSERT ON claims BEGIN
  INSERT INTO claims_fts (rowid, entity, attribute, value, quote)
  VALUES (new.id, new.entity, new.attribute, new.value, new.quote);
END;

CREATE TRIGGER claims_ad AFTER DELETE ON claims BEGIN
  INSERT INTO claims_fts (claims_fts, rowid, entity, attribute, value, quote)
  VALUES ('delete', old.id, old.entity, old.attribute, old.value, old.quote);
END;

CREATE TRIGGER claims_au AFTER UPDATE ON claims BEGIN
  INSERT INTO claims_fts (claims_fts, rowid, entity, attribute, value, quote)
  VALUES ('delete', old.id, old.entity, old.attribute, old.value, old.quote);
  INSERT INTO claims_fts (rowid, entity, attribute, value, quote)
  VALUES (new.id, new.entity, new.attribute, new.value, new.quote);
END;
`;

const MIGRATION_V2 = `
ALTER TABLE turns ADD COLUMN provenance TEXT NOT NULL DEFAULT 'recorded';
ALTER TABLE claims ADD COLUMN evidence_kind TEXT;
`;

/**
 * Memory that updates. `outcome` says what a turn produced (answered, unanswered, recall, chat).
 * `topic_key` groups askings of one subject. `superseded_by` marks a claim a newer check replaced.
 */
const MIGRATION_V3 = `
ALTER TABLE turns ADD COLUMN outcome TEXT;
ALTER TABLE turns ADD COLUMN topic_key TEXT;
ALTER TABLE claims ADD COLUMN topic_key TEXT;
ALTER TABLE claims ADD COLUMN superseded_by INTEGER;
CREATE INDEX claims_current ON claims (superseded_by, topic_key);
`;

/** `resolved` is the standalone question a turn was answered as ("and in Mumbai?" became "Mumbai weather"). */
const MIGRATION_V4 = `
ALTER TABLE turns ADD COLUMN resolved TEXT;
`;

export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  apply(db, 1, MIGRATION_V1);
  apply(db, 2, MIGRATION_V2);
  apply(db, 3, MIGRATION_V3);
  apply(db, 4, MIGRATION_V4);
}

function apply(db: DatabaseSync, version: number, sql: string): void {
  const applied = db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(version);
  if (applied) return;
  db.exec("BEGIN");
  try {
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
      version,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
