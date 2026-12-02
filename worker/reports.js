import { normalize } from './domain.js';

const timestamp = () => new Date().toISOString();
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();

function date(value, fail) {
  if (typeof value !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) fail(400, 'Choose a date and time with a timezone.');
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed)) fail(400, 'Choose a valid date and time.');
  return parsed.toISOString();
}

function bounds(input, fail) {
  const start = date(input.startsAt, fail);
  const end = date(input.endsAt, fail);
  if (end <= start) fail(400, 'The end must be after the start.');
  return [start, end];
}

function score(value, fail, max = 1000000000000) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) fail(400, 'Enter a valid whole number.');
  return value;
}

async function cycleResults(db, cycle, playerId) {
  const [members, breakdown, ancientResults] = await Promise.all([
    all(db, `SELECT p.id, p.name, p.guards_level, COALESCE(SUM(e.quantity),0) chests,
      COALESCE(SUM(e.points*e.quantity),0) points,
      COALESCE(SUM(CASE WHEN e.category='Ancients' THEN e.quantity END),0) ancients,
      COALESCE(SUM(CASE WHEN e.category='Seasonal Store' THEN e.quantity END),0) forest,
      COALESCE(SUM(CASE WHEN e.category='Ragnarök Shop' THEN e.quantity END),0) ragnarok
      FROM players p LEFT JOIN entries e ON e.player_id=p.id AND e.status='confirmed'
        AND e.occurred_at>=? AND e.occurred_at<?
      WHERE p.created_at<? AND (p.active=1 OR e.id IS NOT NULL)
      GROUP BY p.id ORDER BY points DESC,chests DESC,p.name COLLATE NOCASE`,
    cycle.starts_at, cycle.ends_at, cycle.ends_at),
    all(db, `SELECT e.category,e.source,e.chest_name,e.level,SUM(e.quantity) chests,
      SUM(e.points*e.quantity) points FROM entries e
      WHERE e.status='confirmed' AND e.occurred_at>=? AND e.occurred_at<?
      AND (? IS NULL OR e.player_id=?)
      GROUP BY e.category,e.source,e.chest_name,e.level ORDER BY points DESC,chests DESC,e.chest_name`,
    cycle.starts_at, cycle.ends_at, playerId, playerId),
    all(db, `SELECT r.player_id,SUM(r.score) score,
      MAX(CASE r.vault_status WHEN 'raided' THEN 2 WHEN 'built' THEN 1 ELSE 0 END) vault
      FROM clan_event_results r JOIN clan_events e ON e.id=r.event_id
      WHERE e.public=1 AND e.chest_category='Ancients' AND e.starts_at>=? AND e.starts_at<?
      GROUP BY r.player_id`,cycle.starts_at,cycle.ends_at),
  ]);
  const ancientByPlayer = new Map(ancientResults.map(row => [row.player_id,row]));
  return {
    cycle,
    members: members.map(player => ({ ...player, ancients_score:ancientByPlayer.get(player.id)?.score ?? null,
      vault_status: ['unknown','built','raided'][ancientByPlayer.get(player.id)?.vault ?? 0] })),
    breakdown,
  };
}

async function eventResults(db, event) {
  const [results, chestCounts] = await Promise.all([
    all(db, `SELECT r.player_id,p.name,r.score,r.guards_level,r.vault_status,r.updated_at
      FROM clan_event_results r JOIN players p ON p.id=r.player_id
      WHERE r.event_id=? ORDER BY r.score DESC,p.name COLLATE NOCASE`,event.id),
    event.chest_category ? all(db, `SELECT e.player_id, p.name,SUM(e.quantity) chests
      FROM entries e JOIN players p ON p.id=e.player_id
      WHERE e.status='confirmed' AND e.category=? AND e.occurred_at>=? AND e.occurred_at<?
      GROUP BY e.player_id ORDER BY chests DESC,p.name COLLATE NOCASE`,event.chest_category,event.starts_at,event.ends_at) : [],
  ]);
  const targets = JSON.parse(event.targets);
  return { event: {...event, targets}, results: results.map(row => ({ ...row, target: targets[row.guards_level] ?? null })), chestCounts };
}

export async function handleReports({ db, path, method, request, url, admin, body, json, fail, auditStatement }) {
  const entity = path.match(/^\/api\/(cycles|events)(?:\/([\w-]+))?(?:\/(results))?$/);
  if (!entity) return null;
  const [, section, id, collection] = entity;
  if (method === 'GET' && !collection) {
    if (section === 'cycles') {
      const cycles = await all(db, 'SELECT * FROM chest_cycles ORDER BY starts_at DESC');
      if (!id) return json({cycles});
      const cycle = cycles.find(row => row.id === id);
      if (!cycle) fail(404, 'Cycle not found.');
      return json(await cycleResults(db, cycle, url.searchParams.get('player')));
    }
    const visibility = admin ? '' : ' WHERE public=1';
    if (!id) return json({events: await all(db, `SELECT id,name,starts_at,ends_at,public FROM clan_events${visibility} ORDER BY starts_at DESC`)});
    const event = await first(db, 'SELECT * FROM clan_events WHERE id=? AND (public=1 OR ?=1)', id, Number(admin));
    if (!event) fail(404, 'Event not found.');
    return json(await eventResults(db, event));
  }
  if (!admin) fail(401, 'Sign in as admin to manage your clan reports.');
  if (section === 'cycles' && !collection && ((!id && method === 'POST') || (id && method === 'PUT'))) {
    const input = await body(request);
    const [start, end] = bounds(input, fail);
    const key = id || crypto.randomUUID();
    const values = [start, end, score(input.pointsTarget,fail), score(input.forestTarget,fail,10000), score(input.ragnarokTarget,fail,10000), key];
    if (id && !await first(db,'SELECT id FROM chest_cycles WHERE id=?',id)) fail(404,'Cycle not found.');
    const statement = id
      ? db.prepare(`UPDATE chest_cycles SET starts_at=?,ends_at=?,points_target=?,forest_target=?,ragnarok_target=? WHERE id=?
          AND NOT EXISTS(SELECT 1 FROM chest_cycles WHERE starts_at<? AND ends_at>? AND id!=?)`)
        .bind(...values,end,start,key)
      : db.prepare(`INSERT INTO chest_cycles(starts_at,ends_at,points_target,forest_target,ragnarok_target,id)
          SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM chest_cycles WHERE starts_at<? AND ends_at>?)`)
        .bind(...values,end,start);
    const result = await statement.run();
    if (!result.meta.changes) fail(409, 'This cycle overlaps a saved cycle.');
    await auditStatement(db,'cycle.saved',key,`Counting cycle ${start} to ${end}`).run();
    return json({id:key},id ? 200 : 201);
  }
  if (section === 'events' && !collection && ((!id && method === 'POST') || (id && method === 'PUT'))) {
    const input = await body(request);
    const [start,end] = bounds(input,fail);
    const name = typeof input.name === 'string' ? input.name.trim().slice(0,100) : '';
    if (!name) fail(400, 'Enter an event name.');
    const targets = input.targets || {};
    if (Array.isArray(targets) || typeof targets !== 'object') fail(400, 'Enter targets by Guardsmen level.');
    for (const [level,value] of Object.entries(targets)) {
      if (!/^(?:[1-9]|1[0-2])$/.test(level)) fail(400, 'Use Guardsmen levels 1–12.');
      score(value,fail);
    }
    const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0,1200) : '';
    const category = typeof input.chestCategory === 'string' ? input.chestCategory.trim().slice(0,80) : '';
    const fields = [name,start,end,notes,category,Number(input.public === true),JSON.stringify(targets),
      input.summonCount == null ? null : score(input.summonCount,fail,100),
      input.battleMinutes == null ? null : score(input.battleMinutes,fail,1440)];
    const key = id || crypto.randomUUID();
    const statement = id ? db.prepare(`UPDATE clan_events SET name=?,starts_at=?,ends_at=?,notes=?,chest_category=?,public=?,targets=?,summon_count=?,battle_minutes=? WHERE id=?`) :
      db.prepare(`INSERT INTO clan_events(name,starts_at,ends_at,notes,chest_category,public,targets,summon_count,battle_minutes,id) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    if (id && !await first(db,'SELECT id FROM clan_events WHERE id=?',id)) fail(404,'Event not found.');
    if (await first(db,'SELECT id FROM clan_events WHERE name=? AND starts_at=? AND id!=?',name,start,key)) fail(409,'This event already exists.');
    await db.batch([statement.bind(...fields,key),auditStatement(db,'event.saved',key,name)]);
    return json({id:key},id ? 200 : 201);
  }
  if (section === 'events' && collection === 'results' && method === 'PUT') {
    if (!await first(db,'SELECT id FROM clan_events WHERE id=?',id)) fail(404,'Event not found.');
    const input = await body(request);
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 120) fail(400,'Provide 1–120 results.');
    const players = await all(db,`SELECT p.id,p.name,p.guards_level,p.aliases,
      r.guards_level AS event_level,r.vault_status FROM players p
      LEFT JOIN clan_event_results r ON r.player_id=p.id AND r.event_id=?`,id);
    const seen = new Set();
    const results = input.rows.map(row => {
      if (!row || typeof row !== 'object') fail(400, 'Enter a valid result row.');
      const matches = row.playerId ? players.filter(p => p.id===row.playerId) :
        players.filter(p => [p.name,...JSON.parse(p.aliases)].some(alias => normalize(alias)===normalize(row.player)));
      if (matches.length !== 1) fail(400, `Match a single roster player for ${String(row.player || row.playerId || 'this row').slice(0,80)}.`);
      const player = matches[0];
      if (seen.has(player.id)) fail(400,`More than one row matches ${player.name}.`);
      seen.add(player.id);
      const vault = row.vaultStatus || player.vault_status || 'unknown';
      if (!['unknown','built','raided'].includes(vault)) fail(400,'Use unknown, built, or raided for vault status.');
      return { playerId:player.id, score:score(row.score,fail),
        level:score(row.guardsLevel ?? player.event_level ?? player.guards_level,fail,12), vault };
    });
    const upsert = db.prepare(`INSERT INTO clan_event_results(id,event_id,player_id,score,guards_level,vault_status,updated_at)
      SELECT ? || ':' || (value->>'playerId'), ?, value->>'playerId', value->>'score', value->>'level', value->>'vault', ?
      FROM json_each(?) WHERE 1 ON CONFLICT(event_id,player_id) DO UPDATE SET
      score=excluded.score,guards_level=excluded.guards_level,vault_status=excluded.vault_status,updated_at=excluded.updated_at`)
      .bind(id,id,timestamp(),JSON.stringify(results));
    await db.batch([upsert,auditStatement(db,'event.results',id,`Saved ${results.length} player results`)]);
    return json({count:results.length});
  }
  fail(404,'This report action was not found.');
}
