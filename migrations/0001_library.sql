CREATE TABLE shows (
  id TEXT PRIMARY KEY,
  feed_url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE episodes (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  show_id TEXT NOT NULL REFERENCES shows(id),
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  published TEXT NOT NULL,
  duration INTEGER,
  audio_url TEXT NOT NULL,
  transcript_url TEXT,
  page_url TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  job TEXT,
  error TEXT,
  primer TEXT,
  segments TEXT,
  UNIQUE(show_id,guid)
);
CREATE INDEX episodes_by_show_date ON episodes(show_id,published DESC);
