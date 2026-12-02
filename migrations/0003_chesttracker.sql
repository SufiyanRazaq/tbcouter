CREATE TABLE chesttracker_sync (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  starts_at TEXT,
  cursor_at TEXT,
  scan_from TEXT,
  scan_until TEXT,
  scan_after_id TEXT,
  lease_id TEXT,
  lease_until TEXT,
  last_started_at TEXT,
  last_finished_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  imported INTEGER NOT NULL DEFAULT 0,
  review INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  CHECK(enabled = 0 OR starts_at IS NOT NULL),
  CHECK((lease_id IS NULL) = (lease_until IS NULL))
);

INSERT INTO chesttracker_sync(id) VALUES(1);

CREATE TABLE chesttracker_records (
  source_id TEXT PRIMARY KEY NOT NULL,
  ingest_batch TEXT NOT NULL,
  provider_created_at TEXT NOT NULL,
  provider_generated_at TEXT,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100000),
  latest_quantity INTEGER NOT NULL CHECK(latest_quantity BETWEEN 1 AND 100000),
  review_on_import INTEGER NOT NULL CHECK(review_on_import IN (0,1)),
  imported_at TEXT NOT NULL
);

CREATE INDEX idx_chesttracker_record_batch ON chesttracker_records(ingest_batch);
CREATE INDEX idx_chesttracker_quantity_changes ON chesttracker_records(source_id) WHERE latest_quantity <> quantity;

ALTER TABLE entries ADD COLUMN chesttracker_id TEXT REFERENCES chesttracker_records(source_id);
ALTER TABLE entries ADD COLUMN chesttracker_part INTEGER;
CREATE UNIQUE INDEX idx_entries_chesttracker_part ON entries(chesttracker_id, chesttracker_part) WHERE chesttracker_id IS NOT NULL;
