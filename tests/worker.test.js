import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../worker/index.js';
import { resolveReading } from '../worker/domain.js';

class D1 {
 constructor(){
  this.sqlite=new DatabaseSync(':memory:');
  for (const name of ['0001_initial.sql', '0002_clan_reports.sql', '0003_chesttracker.sql']) {
   this.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  }
 }
 prepare(sql){const db=this.sqlite;let args=[];return {bind(...params){args=params;return this;},async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes}};}};}
 async batch(statements){this.sqlite.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());this.sqlite.exec('COMMIT');return result;}catch(e){this.sqlite.exec('ROLLBACK');throw e;}}
}
async function fixture(){
 const env={DB:new D1(),SETUP_TOKEN:'private-test-token',ASSETS:{fetch:()=>new Response('app')}};let cookie='';
 async function call(path,method='GET',payload,authenticated=true,extra={}){
  const headers={'Content-Type':'application/json',Origin:'https://clan.test',...(authenticated&&cookie?{Cookie:cookie}:{}),...extra};
  const response=await worker.fetch(new Request('https://clan.test/api'+path,{method,headers,...(payload===undefined?{}:{body:JSON.stringify(payload)})}),env);
  if(response.headers.get('Set-Cookie'))cookie=response.headers.get('Set-Cookie').split(';')[0];
  const content=response.headers.get('Content-Type')?.includes('application/json')?await response.json():await response.text();return {status:response.status,data:content,headers:response.headers};
 }
 const setup=await call('/auth/setup','POST',{token:env.SETUP_TOKEN,password:'test-password-long',clanName:'Test Clan',clanTag:'TC'});assert.equal(setup.status,200);
 const p=await call('/players','POST',{name:'Felharon',aliases:[],role:'Leader'});assert.equal(p.status,200);
 return {env,call,playerId:p.data.id};
}

test('public viewers see confirmed data but cannot modify it or access evidence',async()=>{
 const {call}=await fixture();
 const state=await call('/state','GET',undefined,false);assert.equal(state.status,200);assert.equal(state.data.admin,false);assert.equal(state.data.settings.clanName,'Test Clan');assert.equal(state.data.catalog.length,46);assert.equal(state.data.activity.length,0);
 assert.equal((await call('/players','POST',{name:'Injected'},false)).status,401);
 assert.equal((await call('/backup','GET',undefined,false)).status,401);
 assert.equal((await call('/entries/nope/evidence','GET',undefined,false)).status,401);
 assert.equal((await call('/players','POST',{name:'X'},true,{Origin:'https://other.test'})).status,403);
});
test('setup is one-time, requires its private token, and login issues an HttpOnly session',async()=>{
 const {call}=await fixture();
 assert.equal((await call('/auth/setup','POST',{token:'wrong',password:'another-long-password'})).status,403);
 assert.equal((await call('/auth/setup','POST',{token:'private-test-token',password:'another-long-password'})).status,409);
 await call('/auth/logout','POST',{});
 assert.equal((await call('/auth/login','POST',{password:'wrong'})).status,401);
 const login=await call('/auth/login','POST',{password:'test-password-long'});assert.equal(login.status,200);assert.match(login.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict/);assert.match(login.headers.get('Set-Cookie'),/Secure/);
});
test('manual retries count once; historical points survive rule changes and player archival',async()=>{
 const {call,playerId}=await fixture();
 const scoring=(await call('/state')).data.catalog.find(r=>r.name==='Common Crypt'&&r.level===15);
 const input={id:'manual-event-0001',playerId,catalogId:scoring.id,chestName:'Orc Chest',quantity:2};
 const created=await call('/entries','POST',input);assert.equal(created.status,200,JSON.stringify(created.data));
 assert.equal((await call('/entries','POST',input)).data.duplicate,true);
 let state=(await call('/state?period=all')).data;assert.equal(state.summary.chests,2);const original=state.summary.points;assert.equal(original,150);
 const rule=state.catalog.find(x=>x.id===input.catalogId);await call('/catalog/'+rule.id,'PUT',{...rule,points:999});
 await call('/players/'+playerId,'PUT',{name:'Felharon',active:false,aliases:[],role:'Leader'});
 state=(await call('/state?period=all')).data;assert.equal(state.summary.chests,2);assert.equal(state.summary.points,original);assert.equal(state.summary.members,0);assert.equal(state.summary.contributors,0);
});
test('capture retries and identical rows are idempotent by session and sequence',async()=>{
 const {call}=await fixture();
 const start=await call('/capture/start','POST',{clientId:'laptop',badge:178});assert.equal(start.status,200);const id=start.data.id;
 assert.equal((await call('/capture/start','POST',{clientId:'other-laptop',badge:178})).status,409);
 const event={clientId:'laptop',seq:1,badgeBefore:178,badgeAfter:177,rawText:'Orc Chest\nFrom: Felharon\nSource: Level 15 Crypt',confidence:98,consensus:2,evidence:'data:image/jpeg;base64,YWJj',occurredAt:new Date().toISOString()};
 const first=await call(`/capture/${id}/event`,'POST',event);assert.equal(first.status,200,JSON.stringify(first.data));assert.equal(first.data.status,'confirmed');
 const repeated=await call(`/capture/${id}/event`,'POST',event);assert.equal(repeated.status,200);assert.equal(repeated.data.duplicate,true);
 const second=await call(`/capture/${id}/event`,'POST',{...event,seq:2,badgeBefore:177,badgeAfter:176});assert.equal(second.status,200,JSON.stringify(second.data));assert.notEqual(first.data.id,second.data.id);
 const invalid=await call(`/capture/${id}/event`,'POST',{...event,seq:3,badgeBefore:176,badgeAfter:176});assert.equal(invalid.status,400);
 const state=(await call('/state?period=all')).data;assert.equal(state.summary.chests,2);assert.equal(state.summary.points,150);
 const evidence=await call('/entries/'+first.data.id+'/evidence');assert.equal(evidence.data.badgeBefore,178);
 await call(`/capture/${id}/stop`,'POST',{clientId:'laptop'});
 assert.equal((await call(`/capture/${id}/event`,'POST',event)).data.duplicate,true);
});
test('uncertain OCR is excluded until reviewed and voiding or restoring updates totals',async()=>{
 const {call,playerId}=await fixture();const start=await call('/capture/start','POST',{clientId:'laptop',badge:10});
 const event={clientId:'laptop',seq:1,badgeBefore:10,badgeAfter:9,rawText:'Orc Chest\nFrom: Felharom\nSource: Level 15 Crypt',confidence:82,consensus:2,evidence:'data:image/jpeg;base64,YWJj',occurredAt:new Date().toISOString()};
 const result=await call(`/capture/${start.data.id}/event`,'POST',event);assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.status,'review');
 let state=(await call('/state?period=all')).data;assert.equal(state.summary.chests,0);assert.equal(state.summary.reviews,1);
 const entry=(await call('/entries/'+result.data.id)).data;const rule=state.catalog.find(x=>x.name==='Common Crypt'&&x.level===15);
 const approved=await call('/entries/'+entry.id,'PUT',{playerId,catalogId:rule.id,chestName:'Orc Chest',quantity:1,occurredAt:entry.occurred_at,updatedAt:entry.updated_at,reason:'Verified screenshot against player roster'});assert.equal(approved.status,200,JSON.stringify(approved.data));
 state=(await call('/state?period=all')).data;assert.equal(state.summary.chests,1);assert.equal(state.summary.points,75);
 await call('/entries/'+entry.id+'/void','POST',{reason:'Accidental duplicate manual correction'});assert.equal((await call('/state?period=all')).data.summary.chests,0);
 await call('/entries/'+entry.id+'/restore','POST',{reason:'Verified original was valid'});assert.equal((await call('/state?period=all')).data.summary.chests,1);
 assert.equal((await call('/entries/'+entry.id,'PUT',{playerId,catalogId:rule.id,chestName:'Orc Chest',quantity:1,occurredAt:entry.occurred_at,updatedAt:'old',reason:'stale update'})).status,409);
});
test('search, pagination, export, and aliases enforce the real data boundary',async()=>{
 const {call,playerId}=await fixture();
 await call('/entries','POST',{id:'manual-event-0002',playerId,catalogId:'rule-9',chestName:'Orc Chest',quantity:1});
 const search=await call('/entries?q=Felharon');assert.equal(search.status,200,JSON.stringify(search.data));assert.equal(search.data.total,1);
 assert.equal((await call('/entries?q=%25')).data.total,0);
 const csv=await call('/export');assert.equal(csv.status,200);assert.match(csv.data,/Orc Chest/);
 assert.equal((await call('/players','POST',{name:'Felharon II',aliases:['Felharon']})).status,409);
 const backup=await call('/backup');assert.equal(backup.status,200);assert.equal(backup.data.version,2);assert.equal(backup.data.entries.length,1);assert.equal(backup.data.players.length,1);assert.ok(backup.data.auditLog.length>0);assert.equal(backup.data.settings.password_hash,undefined);assert.deepEqual(backup.data.chestTrackerRecords,[]);
});

test('WAR scoring is repeatable and zero-point chests count once toward the correct cycle target', async () => {
 const { call, playerId } = await fixture();
 assert.equal((await call('/catalog/war','POST',{},false)).status,401);
 const imported = await call('/catalog/war','POST',{});
 assert.deepEqual(imported.data,{count:288,total:288});
 const state = (await call('/state')).data;
 for (const [name,points] of [['Ascendant Ashen Chest',250],['Legendary Ashen Chest',500]]) {
   const read = resolveReading({rawText:`${name}\nFrom: Felharon\nSource: Epic Ashen Squad`,confidence:98,consensus:2},
     state.players,state.catalog,state.knownChests);
   assert.equal(read.status,'confirmed');
   assert.equal(read.points,points);
 }
 const forest = state.catalog.find(rule=>rule.match_name==='Forest Chest');
 assert.equal(forest.points,0);
 const edited = await call('/catalog/'+forest.id,'PUT',{...forest,name:forest.match_name,points:1});
 assert.equal(edited.status,200);
 assert.equal((await call('/catalog/war','POST',{})).data.count,0);
 assert.equal((await call('/state')).data.catalog.find(rule=>rule.id===forest.id).points,1);
 await call('/catalog/'+forest.id,'PUT',{...forest,name:forest.match_name,points:0});

 const now = Date.now();
 const cycleFields = { startsAt:new Date(now-86400000).toISOString(), endsAt:new Date(now+86400000).toISOString(), pointsTarget:15000, forestTarget:10, ragnarokTarget:5 };
 assert.equal((await call('/cycles','POST',cycleFields,false)).status,401);
 const cycle = await call('/cycles','POST',cycleFields);
 assert.equal(cycle.status,201);
 assert.equal((await call('/cycles','POST',cycleFields)).status,409);
 assert.equal((await call('/cycles/'+cycle.data.id,'PUT',{...cycleFields,pointsTarget:12000})).status,200);

 const started = await call('/capture/start','POST',{clientId:'browser',badge:4});
 const event = { clientId:'browser',seq:1,badgeBefore:4,badgeAfter:3,
  occurredAt:new Date(now).toISOString(),rawText:'Forest Chest\nFrom: Felharon\nSource: Seasonal Store',
  confidence:98,consensus:2,evidence:'data:image/jpeg;base64,YQ==' };
 const path = '/capture/'+started.data.id+'/event';
 assert.equal((await call(path,'POST',event)).data.status,'confirmed');
 assert.equal((await call(path,'POST',event)).data.duplicate,true);
 const conflicting = {...event,seq:2,badgeBefore:3,badgeAfter:2,rawText:'Orc Chest\nFrom: Felharon\nSource: Seasonal Store'};
 assert.equal((await call(path,'POST',conflicting)).data.status,'review');
 const report = (await call('/cycles/'+cycle.data.id+'?player='+playerId,'GET',undefined,false)).data;
 assert.equal(report.cycle.points_target,12000);
 assert.equal(report.members[0].forest,1);
 assert.equal(report.members[0].points,0);
 assert.equal(report.members[0].chests,1);
 assert.equal(report.breakdown[0].chest_name,'Forest Chest');
});

test('event drafts stay private and repeated imports preserve earlier metadata and report against the event target', async () => {
 const { call, playerId } = await fixture();
 await call('/players/'+playerId,'PUT',{name:'Felharon',guardsLevel:6,aliases:['Fel'],role:'Leader'});
 const t=Date.now();
 const fields={name:'Rise of the Ancients',startsAt:new Date(t-60000).toISOString(),endsAt:new Date(t+3600000).toISOString(),
   targets:{5:200000,6:600000},chestCategory:'Ancients',public:false,summonCount:7,battleMinutes:20};
 const created=await call('/events','POST',fields);
 assert.equal(created.status,201);
 const path='/events/'+created.data.id;
 assert.deepEqual((await call('/events','GET',undefined,false)).data.events,[]);
 assert.equal((await call(path,'GET',undefined,false)).status,404);
 const results={rows:[{player:'Fel',score:650000,guardsLevel:6,vaultStatus:'raided'}]};
 assert.equal((await call(path+'/results','PUT',results,false)).status,401);
 assert.equal((await call(path+'/results','PUT',results)).data.count,1);
 assert.equal((await call(path+'/results','PUT',{rows:[{player:'Fel',score:1},{player:'Unknown',score:2}]})).status,400);
 assert.equal((await call(path)).data.results[0].score,650000);
 await call('/players/'+playerId,'PUT',{name:'Felharon',guardsLevel:7,aliases:['Fel'],role:'Leader'});
 assert.equal((await call(path+'/results','PUT',{rows:[{player:'Fel',score:680000}]})).data.count,1);
 await call('/catalog/war','POST',{});
 const ancients=(await call('/state')).data.catalog.find(rule=>rule.match_name==="Ancients' Chest");
 await call('/entries','POST',{id:'event-chest-test',playerId,catalogId:ancients.id,quantity:2});
 assert.equal((await call(path,'PUT',{...fields,public:true})).status,200);
 const published=(await call(path,'GET',undefined,false)).data;
 assert.equal(published.results.length,1);
 assert.equal(published.results[0].guards_level,6);
 assert.equal(published.results[0].target,600000);
 assert.equal(published.results[0].score,680000);
 assert.equal(published.results[0].vault_status,'raided');
 assert.equal(published.chestCounts[0].chests,2);
});

const chestTrackerPath = '/integrations/chesttracker';
const syncClock = Date.parse('2026-11-27T20:00:00.000Z');
const timeAt = (minutes) => new Date(syncClock + minutes * 60_000).toISOString();
const chestId = (id) => '00000000-0000-4000-8000-' + String(id).padStart(12,'0');
const sampleChest = (id, overrides = {}) => ({
 id:chestId(id), name:'Orc Chest', from:'Felharon', source:'Level 15 Crypt', quantity:1,
 generatedAt:timeAt(-5), createdAt:timeAt(-4), ...overrides,
});

function mockChestTracker(t, rows, { failPage = () => false } = {}) {
 const calls = [];
 t.mock.method(globalThis, 'fetch', async (input, options) => {
  const url = new URL(input);
  calls.push({ url, options });
  if (url.pathname === '/v1/authenticate') return Response.json({ authToken:'fixture-scoped-token' });
  if (url.pathname !== '/v1/chests') return Response.json({}, { status:404 });
  if (failPage(url)) return Response.json({ detail:'private-provider-response' }, { status:429 });

  const filters = url.searchParams.getAll('filter');
  const from = filters.find(f => f.startsWith('createdAt,>=,'))?.split(',')[2];
  const until = filters.find(f => f.startsWith('createdAt,<,'))?.split(',')[2];
  const after = filters.find(f => f.startsWith('id,>,'))?.split(',')[2];
  const matches = rows.filter(row => row.createdAt >= from && row.createdAt < until && (!after || row.id > after));
  matches.sort((a,b) => a.id.localeCompare(b.id));
  return Response.json([matches.slice(0,Number(url.searchParams.get('size'))),matches.length]);
 });
 return calls;
}

test('ChestTracker sync is admin-only and reserves its start date after previous history', async (t) => {
 t.mock.timers.enable({ apis:['Date'], now:syncClock });
 const {call, env, playerId} = await fixture();
 const startsAt = timeAt(-5);
 const settings = {enabled:true, startsAt};
 assert.equal((await call(chestTrackerPath,'GET',undefined,false)).status,401);
 assert.equal((await call(chestTrackerPath,'PUT',settings,false)).status,401);
 assert.equal((await call(chestTrackerPath+'/sync','POST',{},false)).status,401);
 assert.equal((await call(chestTrackerPath,'PUT',settings,true,{Origin:'https://other.test'})).status,403);
 assert.equal((await call(chestTrackerPath,'PUT',settings)).status,409);
 env.CHESTTRACKER_TOKEN = 'fixture-scoped-token';
 let accessDenied = true;
 mockChestTracker(t, [], { failPage: () => accessDenied });
 assert.equal((await call(chestTrackerPath,'PUT',{...settings, startsAt:timeAt(6)})).status,400);
 assert.equal((await call(chestTrackerPath,'PUT',settings)).status,502);
 assert.equal((await call(chestTrackerPath)).data.startsAt,null);
 accessDenied = false;

 const manual = {id:'entry-before-feed', playerId, catalogId:'rule-9', chestName:'Orc Chest', occurredAt:timeAt(-6)};
 assert.equal((await call('/entries','POST',manual)).status,200);
 assert.match((await call(chestTrackerPath,'PUT',{...settings, startsAt:timeAt(-6)})).data.error,/latest manual or live capture/);
 const capture = (await call('/capture/start','POST',{clientId:'sync-test',badge:1})).data;
 assert.match((await call(chestTrackerPath,'PUT',settings)).data.error,/Stop live capture/);
 assert.equal((await call('/capture/'+capture.id+'/stop','POST',{clientId:'sync-test'})).status,200);
 assert.equal((await call(chestTrackerPath,'PUT',settings)).data.startsAt,startsAt);
 assert.equal((await call(chestTrackerPath,'PUT',{...settings, startsAt:timeAt(-4)})).status,409);
 assert.equal((await call('/capture/start','POST',{clientId:'sync-test',badge:1})).status,409);
 assert.equal((await call('/entries','POST',{...manual, id:'entry-within-feed', occurredAt:startsAt})).status,409);
 assert.equal((await call('/entries','POST',{...manual, id:'chesttracker:reserved', occurredAt:timeAt(-7)})).status,400);

 const original = (await call('/entries/'+manual.id)).data;
 assert.equal((await call('/entries/'+manual.id,'PUT',{
  ...manual, occurredAt:startsAt, updatedAt:original.updated_at, reason:'Check the feed boundary',
 })).status,409);
 const paused = (await call(chestTrackerPath,'PUT',{enabled:false})).data;
 assert.equal(paused.enabled,false);
 assert.equal(paused.startsAt,startsAt);
 assert.equal((await call('/entries','POST',{...manual, id:'entry-during-pause', occurredAt:startsAt})).status,409);
 assert.equal((await call('/state')).data.chestTrackerEnabled,true);
 assert.equal((await call('/state','GET',undefined,false)).data.chestTrackerEnabled,undefined);
});

test('ChestTracker imports identical gifts and grouped quantities once, including across cron retries', async (t) => {
 t.mock.timers.enable({ apis:['Date'], now:syncClock });
 const {call, env} = await fixture();
 Object.assign(env, {
  CHESTTRACKER_EMAIL:'sync@example.test', CHESTTRACKER_PASSWORD:'fixture-password', CHESTTRACKER_MEMBER_ID:chestId(42),
 });
 const rows = [sampleChest(1), sampleChest(2), sampleChest(3,{quantity:205}),
  sampleChest(4,{from:'Unknown player'}), sampleChest(5,{source:'Mystery crypt'}),
  sampleChest(6,{generatedAt:null}), sampleChest(7,{generatedAt:timeAt(-12)}), sampleChest(8,{quantity:null})];
 const calls = mockChestTracker(t,rows);
 const startsAt = timeAt(-10);
 assert.equal((await call(chestTrackerPath,'PUT',{enabled:true, startsAt})).status,200);
 calls.length = 0;
 const result = await call(chestTrackerPath+'/sync','POST',{});
 assert.equal(result.status,200);
 assert.equal(result.data.lastError,null);
 assert.equal(result.data.catchingUp,false);
 assert.equal(result.data.imported,7);
 assert.equal(result.data.review,4);
 assert.equal(result.data.seen,8);
 assert.equal(result.data.cursorAt,timeAt(-1));
 assert.equal(calls.length,2);
 assert.equal(calls[0].url.href,'https://api.chesttracker.com/v1/authenticate');
 assert.equal(calls[0].options.method,'POST');
 assert.deepEqual(JSON.parse(calls[0].options.body),{
  email:'sync@example.test', password:'fixture-password', memberId:chestId(42), remember:false,
 });
 assert.equal(calls[1].url.origin,'https://api.chesttracker.com');
 assert.equal(calls[1].url.pathname,'/v1/chests');
 assert.equal(calls[1].options.headers.Authorization,'Bearer fixture-scoped-token');
 assert.equal(calls[1].options.redirect,'error');

 const state = (await call('/state?period=all')).data;
 assert.equal(state.summary.chests,207);
 assert.equal(state.summary.points,207*75);
 assert.deepEqual(state.reviews.map(row=>row.review_reason).sort(),[
  'ChestTracker did not provide a valid generation time', 'No exact scoring rule for this source and level',
  'Player is missing from the clan roster', 'Verify the quantity. ChestTracker did not provide a supported quantity',
 ]);
 const backup = (await call('/backup')).data;
 assert.equal(backup.chestTrackerRecords.length,7);
 for (const secret of [env.CHESTTRACKER_PASSWORD,env.CHESTTRACKER_EMAIL,'fixture-scoped-token']) {
  assert.equal(JSON.stringify(backup).includes(secret),false);
  assert.equal(JSON.stringify(result.data).includes(secret),false);
 }
 const separate = backup.entries.filter(row => [chestId(1),chestId(2)].includes(row.chesttracker_id));
 assert.equal(separate.length,2);
 assert.notEqual(separate[0].id,separate[1].id);
 assert.equal(separate[0].occurred_at,separate[1].occurred_at);
 assert.deepEqual(backup.entries.filter(row=>row.chesttracker_id===chestId(3)).map(row=>row.quantity).sort((a,b)=>a-b),[5,100,100]);

 const rule = state.catalog.find(row=>row.id==='rule-9');
 assert.equal((await call('/catalog/'+rule.id,'PUT',{...rule,points:199})).status,200);
 const voided = separate.find(row=>row.chesttracker_id===chestId(1));
 assert.equal((await call('/entries/'+voided.id+'/void','POST',{reason:'Verified replay preserves this decision'})).status,200);
 rows[2].quantity=210;
 t.mock.timers.setTime(syncClock+2*60_000);
 await worker.scheduled({},env);
 const repeated = (await call(chestTrackerPath)).data;
 assert.equal(repeated.imported,0);
 assert.equal(repeated.seen,8);
 assert.equal(repeated.quantityChanges,1);
 assert.equal(repeated.changedRecords[0].originalQuantity,205);
 assert.equal(repeated.changedRecords[0].latestQuantity,210);
 const unchanged = (await call('/state?period=all')).data;
 assert.equal(unchanged.summary.chests,206);
 assert.equal(unchanged.summary.points,206*75);
 assert.equal((await call('/entries/'+voided.id)).data.status,'void');
 const part = backup.entries.find(row => row.chesttracker_id === chestId(3) && row.quantity === 5);
 assert.equal((await call('/entries/'+part.id,'PUT',{
  playerId:part.player_id, catalogId:part.catalog_id, chestName:part.chest_name, occurredAt:part.occurred_at,
  quantity:10, updatedAt:part.updated_at, reason:'Compared the revised quantity against the provider',
 })).status,200);
 assert.equal((await call(chestTrackerPath)).data.quantityChanges,0);
 assert.equal((await call('/state?period=all')).data.summary.points,211*75);
});

test('ChestTracker resumes a failed pagination window and finds later records on the next run', async (t) => {
 t.mock.timers.enable({ apis:['Date'], now:syncClock });
 const {call, env} = await fixture();
 env.CHESTTRACKER_TOKEN = 'fixture-scoped-token';
 const rows=Array.from({length:102},(_,index)=>sampleChest(index+1));
 let shouldFail=true;
 const failure = url => shouldFail && url.searchParams.getAll('filter').includes('id,>,'+chestId(100));
 const calls = mockChestTracker(t,rows,{failPage:failure});
 const startsAt=timeAt(-10);
 assert.equal((await call(chestTrackerPath,'PUT',{enabled:true,startsAt})).status,200);
 calls.length = 0;
 const partial=(await call(chestTrackerPath+'/sync','POST',{})).data;
 assert.match(partial.lastError,/rate limiting/);
 assert.doesNotMatch(JSON.stringify(partial),/private-provider-response/);
 assert.equal(partial.lastSuccessAt,null);
 assert.equal(partial.cursorAt,startsAt);
 assert.equal(partial.catchingUp,true);
 assert.equal(partial.imported,100);
 assert.equal(calls.length,2);

 shouldFail=false;
 rows.push(sampleChest(103,{generatedAt:timeAt(0),createdAt:timeAt(1)}));
 t.mock.timers.setTime(syncClock+4*60_000);
 await worker.scheduled({},env);
 const resumed=(await call(chestTrackerPath)).data;
 assert.equal(resumed.imported,2);
 assert.equal(resumed.seen,2);
 assert.equal(resumed.lastError,null);
 assert.equal(resumed.cursorAt,timeAt(-1));
 assert.equal(resumed.catchingUp,false);
 assert.deepEqual(calls[2].url.searchParams.getAll('filter'),calls[1].url.searchParams.getAll('filter'));
 assert.equal((await call('/state?period=all')).data.summary.chests,102);

 const next=(await call(chestTrackerPath+'/sync','POST',{})).data;
 assert.equal(next.imported,1);
 assert.equal(next.cursorAt,timeAt(3));
 assert.equal((await call('/state?period=all')).data.summary.chests,103);
});
