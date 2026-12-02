import { ChestTrackerError, chestTrackerCredentialsReady, openChestTracker } from './chesttracker-client.js';
import { structuredReadingResolver } from './domain.js';
import {
  acquireChestTrackerRun, finishChestTrackerRun, importChestTrackerRows, readChestTrackerSettings,
} from './chesttracker-store.js';

const PAGE_SIZE = 100;
const PAGES_PER_RUN = 4;
const OVERLAP_MS = 15 * 60_000;
const SETTLE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function integrationError(status, message) {
  return Object.assign(new Error(message), { status });
}

function parseTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(+date) ? date.toISOString() : null;
}

function normalizeRecords(rows, from, until, afterId) {
  let previous = afterId || '';
  return rows.map((row) => {
    const id = typeof row?.id === 'string' && UUID.test(row.id) ? row.id.toLowerCase() : '';
    const createdAt = parseTimestamp(row?.createdAt);
    if (!id || id <= previous || !createdAt || createdAt < from || createdAt >= until) {
      throw integrationError(502, 'ChestTracker returned records outside the requested order or date range. The sync checkpoint is safe.');
    }
    previous = id;
    const asText = (value) => typeof value === 'string' ? value.trim().slice(0, 300) : '';
    const generatedAt = parseTimestamp(row.generatedAt);
    return {
      id,
      createdAt,
      generatedAt: generatedAt && Date.parse(generatedAt) <= Date.parse(createdAt) + 5 * 60_000 ? generatedAt : null,
      chestName: asText(row.name),
      source: asText(row.source),
      playerName: asText(row.from),
      quantity: row.quantity,
    };
  });
}

export async function checkChestTrackerConnection(env) {
  try {
    const client = await openChestTracker(env);
    const until = new Date();
    const from = new Date(+until - 60 * 60_000).toISOString();
    const end = until.toISOString();
    const { rows } = await client.page({ from, until: end, size: 1 });
    normalizeRecords(rows, from, end);
  } catch (error) {
    if (error instanceof ChestTrackerError) throw integrationError(502, error.message);
    throw error;
  }
}

function chestTrackerStatus(env, state, now = new Date()) {
  return {
    configured: chestTrackerCredentialsReady(env),
    enabled: Boolean(state?.enabled),
    startsAt: state?.starts_at ?? null,
    cursorAt: state?.cursor_at ?? null,
    lastStartedAt: state?.last_started_at ?? null,
    lastFinishedAt: state?.last_finished_at ?? null,
    lastSuccessAt: state?.last_success_at ?? null,
    lastError: state?.last_error ?? null,
    imported: state?.imported ?? 0,
    review: state?.review ?? 0,
    seen: state?.seen ?? 0,
    running: Boolean(state?.lease_id && state.lease_until > now.toISOString()),
    catchingUp: Boolean(state?.scan_until),
    quantityChanges: state?.quantity_changes ?? 0,
  };
}

export async function getChestTrackerStatus(env) {
  const status = chestTrackerStatus(env, await readChestTrackerSettings(env.DB));
  if (!status.quantityChanges) return status;
  const { results } = await env.DB.prepare(`SELECT e.id AS entryId, e.player_name AS playerName,
      e.chest_name AS chestName, e.source, c.quantity AS originalQuantity, c.latest_quantity AS latestQuantity
    FROM chesttracker_records c JOIN entries e ON e.chesttracker_id=c.source_id AND e.chesttracker_part=1
    WHERE c.latest_quantity<>c.quantity AND c.latest_quantity<>COALESCE((
      SELECT SUM(quantity) FROM entries WHERE chesttracker_id=c.source_id AND status<>'void'
    ),0) ORDER BY c.imported_at DESC LIMIT 10`).all();
  return { ...status, changedRecords: results };
}

export async function runChestTrackerSync(env, chestNames, { fetcher = fetch, scheduled = false } = {}) {
  const db = env.DB;
  if (!chestTrackerCredentialsReady(env)) {
    if (scheduled) return;
    throw integrationError(409, 'Set the ChestTracker credentials in Cloudflare before syncing.');
  }

  const now = new Date();
  const state = await acquireChestTrackerRun(db, { now });
  if (!state) {
    if (scheduled) return;
    const current = await readChestTrackerSettings(db);
    throw integrationError(409, current?.enabled ? 'A ChestTracker sync is already running.' : 'Enable ChestTracker sync first.');
  }

  const counts = { imported: 0, review: 0, seen: 0 };
  const finish = (result) => finishChestTrackerRun(db, { leaseId: state.lease_id, ...counts, ...result });
  const cursorAt = state.cursor_at || state.starts_at;
  const from = state.scan_from || new Date(Math.max(Date.parse(state.starts_at), Date.parse(cursorAt) - OVERLAP_MS)).toISOString();
  const until = state.scan_until || new Date(+now - SETTLE_MS).toISOString();
  let afterId = state.scan_after_id;
  let progress = {};
  try {
    if (until <= cursorAt && !state.scan_until) {
      await finish({});
      return;
    }
    const [client, players, catalog] = await Promise.all([
      openChestTracker(env, fetcher),
      db.prepare('SELECT id,name,active,aliases FROM players').bind().all().then(result => result.results),
      db.prepare('SELECT * FROM catalog WHERE active=1').bind().all().then(result => result.results),
    ]);
    const resolveReading = structuredReadingResolver(players, catalog, chestNames);
    for (let i = 0; i < PAGES_PER_RUN; i++) {
      const { rows, total } = await client.page({ from, until, afterId, size: PAGE_SIZE });
      if (rows.length > PAGE_SIZE || total < rows.length || (!rows.length && total)) {
        throw integrationError(502, 'ChestTracker returned an incomplete page. The sync will retry.');
      }
      const records = normalizeRecords(rows, from, until, afterId);
      if (records.length) {
        const stats = await importChestTrackerRows(db, { leaseId: state.lease_id, startsAt: state.starts_at, rows: records, resolveReading });
        counts.imported += stats.imported;
        counts.review += stats.review;
        counts.seen += stats.seen;
        afterId = records.at(-1).id;
        progress = { scanFrom: from, scanUntil: until, scanAfterId: afterId };
      }
      if (total === rows.length) {
        progress = { cursorAt: until, scanFrom: null, scanUntil: null, scanAfterId: null };
        break;
      }
    }
    await finish(progress);
  } catch (error) {
    const message = error instanceof ChestTrackerError || error.status ? error.message : 'The sync could not finish. Saved records are safe to retry.';
    await finish({ ...progress, error: message });
  }
}
