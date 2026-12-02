const LEASE_MS = 4 * 60 * 1000;
const EARLIEST_DATE = Date.UTC(2000, 0, 1);

function storeError(status, message) {
  return Object.assign(new Error(message), { status });
}

function dateString(value) {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isFinite(+date) && +date >= EARLIEST_DATE ? date.toISOString() : null;
}

export function readChestTrackerSettings(db) {
  return db.prepare(`SELECT chesttracker_sync.*,
      (SELECT COUNT(*) FROM chesttracker_records r WHERE latest_quantity<>quantity AND latest_quantity<>COALESCE((
        SELECT SUM(quantity) FROM entries WHERE chesttracker_id=r.source_id AND status<>'void'
      ),0)) AS quantity_changes
    FROM chesttracker_sync WHERE id=1`).first();
}

export async function configureChestTracker(db, { enabled, startsAt, beforeEnable, now = new Date() }) {
  const existing = await readChestTrackerSettings(db);
  if (startsAt != null && existing.starts_at && dateString(startsAt) !== existing.starts_at) {
    throw storeError(409, 'The ChestTracker start time is fixed once this feed has been enabled.');
  }

  if (!enabled) {
    await db.prepare(`UPDATE chesttracker_sync SET enabled=0, lease_id=NULL, lease_until=NULL,
      last_finished_at=CASE WHEN lease_id IS NULL THEN last_finished_at ELSE ? END WHERE id=1`)
      .bind(now.toISOString()).run();
    return readChestTrackerSettings(db);
  }

  const start = existing.starts_at ?? dateString(startsAt);
  if (!start || +new Date(start) > +now + 300000) {
    throw storeError(400, 'Choose a valid ChestTracker start time.');
  }

  if (!existing.enabled) await beforeEnable();

  const seconds = Math.floor(+now / 1000);
  const result = await db.prepare(`UPDATE chesttracker_sync
    SET enabled=1, starts_at=COALESCE(starts_at,?), cursor_at=COALESCE(cursor_at,?)
    WHERE id=1 AND (starts_at IS NULL OR starts_at=?)
      AND NOT EXISTS(SELECT 1 FROM capture_sessions WHERE status='active' AND lease_until>?)
      AND (starts_at IS NOT NULL OR NOT EXISTS(
        SELECT 1 FROM entries WHERE occurred_at>=? AND origin IN ('manual','capture')
      ))`).bind(start, start, start, seconds, start).run();

  if (!result.meta.changes) {
    const activeCapture = await db.prepare(`SELECT id FROM capture_sessions WHERE status='active' AND lease_until>? LIMIT 1`).bind(seconds).first();
    if (activeCapture) throw storeError(409, 'Stop live capture before enabling ChestTracker sync.');
    const current = await readChestTrackerSettings(db);
    if (current.starts_at && current.starts_at !== start) {
      throw storeError(409, 'The ChestTracker start time was set in another window. Refresh and try again.');
    }
    throw storeError(409, 'Choose a start time after the latest manual or live capture entry to avoid counting the same chests twice.');
  }

  return readChestTrackerSettings(db);
}

export function acquireChestTrackerRun(db, { now = new Date() } = {}) {
  const start = now.toISOString();
  return db.prepare(`UPDATE chesttracker_sync
    SET lease_id=?, lease_until=?, last_started_at=?
    WHERE id=1 AND enabled=1 AND (lease_until IS NULL OR lease_until<=?)
    RETURNING *`)
    .bind(crypto.randomUUID(), new Date(+now + LEASE_MS).toISOString(), start, start).first();
}

export async function finishChestTrackerRun(db, {
  leaseId, cursorAt, scanFrom, scanUntil, scanAfterId,
  imported = 0, review = 0, seen = 0, error = null, now = new Date(),
}) {
  const timestamp = now.toISOString();
  const updateScan = scanFrom !== undefined && scanUntil !== undefined && scanAfterId !== undefined;
  const result = await db.prepare(`UPDATE chesttracker_sync
    SET lease_id=NULL, lease_until=NULL, last_finished_at=?,
      last_success_at=CASE WHEN ? IS NULL THEN ? ELSE last_success_at END,
      last_error=?, imported=?, review=?, seen=?,
      cursor_at=MAX(cursor_at, COALESCE(?,cursor_at)),
      scan_from=CASE WHEN ? THEN ? ELSE scan_from END,
      scan_until=CASE WHEN ? THEN ? ELSE scan_until END,
      scan_after_id=CASE WHEN ? THEN ? ELSE scan_after_id END
    WHERE id=1 AND lease_id=? AND lease_until>?`)
    .bind(timestamp, error, timestamp, error, imported, review, seen, cursorAt ?? null,
      Number(updateScan), scanFrom ?? null, Number(updateScan), scanUntil ?? null,
      Number(updateScan), scanAfterId ?? null, leaseId, timestamp).run();
  return Boolean(result.meta.changes);
}

function makeImportRow(row, startsAt, resolveReading) {
  const { id } = row;
  const createdAt = dateString(row.createdAt);
  const generatedAt = dateString(row.generatedAt);
  if (!createdAt || typeof id !== 'string') {
    throw storeError(502, 'ChestTracker returned a record with an invalid identifier or collection time.');
  }
  const occurredAt = generatedAt ?? createdAt;
  if (occurredAt < startsAt) return null;

  const validQuantity = Number.isSafeInteger(row.quantity) && row.quantity >= 1 && row.quantity <= 100000;
  const quantity = validQuantity ? row.quantity : 1;
  const resolved = resolveReading(row);
  const reviewReason = [
    resolved.reviewReason,
    generatedAt ? '' : 'ChestTracker did not provide a valid generation time',
    validQuantity ? '' : 'Verify the quantity. ChestTracker did not provide a supported quantity',
  ].filter(Boolean).join('. ');
  return {
    sourceId: id, entryPrefix: `chesttracker:${crypto.randomUUID()}`,
    createdAt, generatedAt, occurredAt, quantity, review: reviewReason ? 1 : 0, reviewReason,
    playerId: resolved.playerId, playerName: resolved.playerName,
    catalogId: resolved.catalogId, chestName: resolved.chestName, source: resolved.source,
    level: resolved.level, points: resolved.points, category: resolved.category,
    rawText: [row.chestName, `From: ${row.playerName}`, `Source: ${row.source}`].join('\n').slice(0, 5000),
  };
}

export async function importChestTrackerRows(db, {
  leaseId, startsAt, rows, resolveReading, now = new Date(),
}) {
  const uniqueRows = new Map();
  for (const row of rows) {
    if (uniqueRows.has(row.id)) continue;
    const candidate = makeImportRow(row, startsAt, resolveReading);
    if (candidate) uniqueRows.set(row.id, candidate);
  }
  if (!uniqueRows.size) return { imported: 0, review: 0, seen: rows.length };

  const incoming = JSON.stringify([...uniqueRows.values()]);
  const batchId = crypto.randomUUID();
  const timestamp = now.toISOString();
  const [lease] = await db.batch([
    db.prepare(`UPDATE chesttracker_sync SET lease_until=?
      WHERE id=1 AND enabled=1 AND lease_id=? AND lease_until>?`)
      .bind(new Date(+now + LEASE_MS).toISOString(), leaseId, timestamp),
    db.prepare(`INSERT INTO chesttracker_records(source_id, ingest_batch, provider_created_at, provider_generated_at,
      quantity, latest_quantity, review_on_import, imported_at)
      SELECT value->>'sourceId', ?, value->>'createdAt', value->>'generatedAt',
        value->>'quantity', value->>'quantity', value->>'review', ?
      FROM json_each(?)
      WHERE EXISTS(SELECT 1 FROM chesttracker_sync WHERE id=1 AND enabled=1 AND lease_id=? AND lease_until>?)
      ON CONFLICT(source_id) DO UPDATE SET latest_quantity=excluded.quantity
        WHERE chesttracker_records.latest_quantity<>excluded.quantity`)
      .bind(batchId, timestamp, incoming, leaseId, timestamp),
    db.prepare(`WITH RECURSIVE parts(value, remaining, part) AS (
      SELECT incoming.value, records.quantity, 1
      FROM json_each(?) AS incoming
      JOIN chesttracker_records AS records ON records.source_id=incoming.value->>'sourceId'
      WHERE records.ingest_batch=?
      UNION ALL SELECT value, remaining-100, part+1 FROM parts WHERE remaining>100
    )
      INSERT INTO entries(id, player_id, player_name, catalog_id, chest_name, source, level, points,
        quantity, status, origin, raw_text, review_reason, occurred_at, created_at, updated_at, category,
        chesttracker_id, chesttracker_part)
      SELECT (value->>'entryPrefix') || ':' || part,
        value->>'playerId', value->>'playerName', value->>'catalogId', value->>'chestName',
        value->>'source', value->>'level', value->>'points', MIN(remaining,100),
        CASE value->>'review' WHEN 1 THEN 'review' ELSE 'confirmed' END,
        'import', value->>'rawText', value->>'reviewReason', value->>'occurredAt', ?, ?,
        value->>'category', value->>'sourceId', part
      FROM parts`)
      .bind(incoming, batchId, timestamp, timestamp),
  ]);
  if (!lease.meta.changes) throw storeError(409, 'ChestTracker sync was paused or its run expired.');

  const results = await db.prepare(`SELECT COUNT(*) AS imported, COALESCE(SUM(review_on_import),0) AS review
    FROM chesttracker_records WHERE ingest_batch=?`).bind(batchId).first();
  return { ...results, seen: rows.length };
}
