CREATE TABLE plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  played_at INTEGER NOT NULL,
  listened_sec INTEGER NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX plays_by_played_at ON plays(played_at DESC);
CREATE INDEX plays_by_episode ON plays(episode_id, played_at DESC);
