ALTER TABLE catalog ADD COLUMN match_name TEXT;
ALTER TABLE catalog ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE entries ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE players ADD COLUMN guards_level INTEGER NOT NULL DEFAULT 0 CHECK(guards_level BETWEEN 0 AND 12);

CREATE TABLE chest_cycles (
  id TEXT PRIMARY KEY,
  starts_at TEXT NOT NULL UNIQUE,
  ends_at TEXT NOT NULL CHECK(ends_at > starts_at),
  points_target INTEGER NOT NULL CHECK(points_target >= 0),
  forest_target INTEGER NOT NULL CHECK(forest_target >= 0),
  ragnarok_target INTEGER NOT NULL CHECK(ragnarok_target >= 0)
);

CREATE TABLE clan_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK(ends_at > starts_at),
  notes TEXT NOT NULL DEFAULT '',
  chest_category TEXT NOT NULL DEFAULT '',
  public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
  targets TEXT NOT NULL DEFAULT '{}',
  summon_count INTEGER,
  battle_minutes INTEGER,
  UNIQUE(name, starts_at)
);

CREATE TABLE clan_event_results (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES clan_events(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  score INTEGER NOT NULL CHECK(score >= 0),
  guards_level INTEGER NOT NULL CHECK(guards_level BETWEEN 0 AND 12),
  vault_status TEXT NOT NULL CHECK(vault_status IN ('unknown','built','raided')),
  updated_at TEXT NOT NULL,
  UNIQUE(event_id, player_id)
);
CREATE INDEX idx_event_results ON clan_event_results(event_id, score DESC);
