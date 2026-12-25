-- The index of what is in the picture store, and the call log.
-- Times are milliseconds since 1970. Every row belongs to one signed-in account.

CREATE TABLE pictures (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('made', 'photo')),
  status TEXT NOT NULL CHECK (status IN ('awaiting', 'working', 'done', 'failed')),
  title TEXT NOT NULL,
  model TEXT,
  size TEXT,
  ratio TEXT,
  parent_id TEXT,
  media_type TEXT,
  bytes INTEGER,
  has_small INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  error TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX pictures_by_owner ON pictures (owner, created_at DESC);

-- A share link is stored only as a digest of its random part.
CREATE TABLE shares (
  token_hash TEXT PRIMARY KEY,
  picture_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX shares_by_picture ON shares (picture_id);

CREATE TABLE settings (
  owner TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE reference_sets (
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  pictures TEXT NOT NULL,
  PRIMARY KEY (owner, name)
);

-- The call log: ids, sizes, times and cost. Never a title, a prompt or a picture.
CREATE TABLE calls (
  picture_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  model TEXT NOT NULL,
  size TEXT,
  reference_count INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  estimate_usd REAL,
  cost_usd REAL,
  bytes INTEGER,
  latency_ms INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX calls_by_model ON calls (owner, model, size);
