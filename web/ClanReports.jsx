import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Search, Trophy, Radio } from 'lucide-react';
import { api, format, localDate } from './api.js';
import { Badge, Button, Empty, ErrorMessage, Field, Modal, SectionHead } from './components.jsx';
import './reports.css';

const localInput = date => new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
const dateLabel = (value,timezone) => localDate(value,timezone,true);
const guard = n => n ? 'G'+n : '—';
const phase = item => Date.now() < Date.parse(item.starts_at) ? 'Upcoming'
  : Date.now() < Date.parse(item.ends_at) ? 'Active' : 'Ended';

function useReport(endpoint, demo) {
  const [result,setResult] = useState(null);
  const [error,setError] = useState('');
  const [version,reload] = useState(0);
  useEffect(() => {
    if (!endpoint || demo) return;
    let current = true;
    setError('');
    const load = async () => {
      try { const value = await api(endpoint); if (current) {setResult({endpoint,value}); setError('');} }
      catch (err) { if (current) setError(err.message); }
    };
    load();
    const timer = setInterval(load,30000);
    return () => { current = false; clearInterval(timer); };
  },[endpoint,demo,version]);
  return { data: result?.endpoint === endpoint ? result.value : null, error, reload: () => reload(v=>v+1) };
}

function ReportForm({title, close, children, onSubmit, label='Save'}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  return <Modal title={title} onClose={close}>
    <form onSubmit={async e => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      setError('');
      try { await onSubmit(); } catch (err) { setError(err.message); }
      finally { setBusy(false); }
    }}>
      <div className="form-fields">{children}</div>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
        <Button type="submit" busy={busy}>{label}</Button>
      </div>
    </form>
  </Modal>;
}

function ReportDates({values,setValues}) {
  return <div className="form-grid">
    <Field label="Starts" hint="Your device timezone"><input type="datetime-local" required value={values.startsAt} onChange={e=>setValues({...values,startsAt:e.target.value})}/></Field>
    <Field label="Ends" hint="Your device timezone"><input type="datetime-local" required value={values.endsAt} onChange={e=>setValues({...values,endsAt:e.target.value})}/></Field>
  </div>;
}

function ReportTable({headers,children}) {
  return <div className="table-scroll"><table className="data-table report-table">
    <thead><tr>{headers.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}

function Progress({value,target}) {
  const pct = target ? Math.round(value / target * 100) : null;
  return <div className="report-progress">
    <span>{format(value)}{target ? ' / '+format(target) : ''}</span>
    {pct !== null && <Badge variant={pct >= 100 ? 'green' : pct >= 80 ? 'amber' : 'neutral'}>{pct}%</Badge>}
  </div>;
}

function CycleForm({cycle,settings,save,close}) {
  const [values,setValues] = useState(() => ({
    startsAt:localInput(cycle ? new Date(cycle.starts_at) : new Date()),
    endsAt:localInput(cycle ? new Date(cycle.ends_at) : new Date(Date.now()+7*86400000)),
    pointsTarget:cycle?.points_target ?? settings.weeklyTarget,forestTarget:cycle?.forest_target ?? 0,ragnarokTarget:cycle?.ragnarok_target ?? 0,
  }));
  return <ReportForm title={cycle?'Edit counting cycle':'Set up a counting cycle'} close={close} onSubmit={() => save({
    ...values, startsAt:new Date(values.startsAt).toISOString(),endsAt:new Date(values.endsAt).toISOString(),
  })}>
    <ReportDates values={values} setValues={setValues}/>
    {[['pointsTarget','Chest points per player',10000000],['forestTarget','Seasonal Store chests per player',10000],['ragnarokTarget','Ragnarök Shop chests per player',10000]].map(([key,label,max]) =>
      <Field key={key} label={label}><input type="number" min="0" max={max} required value={values[key]} onChange={e=>setValues({...values,[key]:Number(e.target.value)})}/></Field>
    )}
  </ReportForm>;
}

export function Cycles({workspace, notify}) {
  const {settings,admin,demo} = workspace;
  const list = useReport('/cycles',demo);
  const [selected,setSelected] = useState('');
  const [member,setMember] = useState('');
  const [filter,setFilter] = useState('');
  const [editing,setEditing] = useState(null);
  const cycles = list.data?.cycles ?? [];
  const id = selected || cycles.find(c=>phase(c)==='Active')?.id || cycles[0]?.id;
  const detail = useReport(id ? '/cycles/'+id+(member?'?player='+encodeURIComponent(member):'') : '',demo);
  const cycle = detail.data?.cycle;
  const members = detail.data?.members ?? [];
  const shown = members.filter(p=>p.name.toLowerCase().includes(filter.toLowerCase()));
  const met = cycle ? members.filter(p=>p.points>=cycle.points_target && p.forest>=cycle.forest_target && p.ragnarok>=cycle.ragnarok_target).length : 0;
  return <>
    <section className="panel report-panel">
      <SectionHead title="Counting cycles" subtitle="Compare chest points and shop requirements for each saved period."
        action={admin&&!demo&&<Button icon={Plus} onClick={()=>setEditing({})}>New cycle</Button>}/>
      <ErrorMessage>{list.error || detail.error}</ErrorMessage>
      {cycles.length > 0 && <div className="report-controls">
        <label>Cycle <select value={id} onChange={e=>{setSelected(e.target.value);setMember('');}}>
          {cycles.map(c=><option key={c.id} value={c.id}>{dateLabel(c.starts_at,settings.timezone)} – {dateLabel(c.ends_at,settings.timezone)} · {phase(c)}</option>)}
        </select></label>
        <label className="search-box"><Search size={16}/><input aria-label="Find player" placeholder="Find player…" value={filter} onChange={e=>setFilter(e.target.value)}/></label>
        {admin && cycle && <Button icon={Pencil} variant="secondary" onClick={()=>setEditing(cycle)}>Edit cycle</Button>}
      </div>}
      {cycle ? <>
        <p className="report-summary"><Badge>{phase(cycle)}</Badge> {format(met)} of {format(members.length)} roster members meeting all chest targets.</p>
        <ReportTable headers={['Player','Guards','Chest points','Seasonal Store','Ragnarök Shop','Ancients points','Ancients chests','Vault','Total chests']}>
          {shown.map(p=><tr key={p.id}>
            <td><button className="name-link" onClick={()=>setMember(p.id)}>{p.name}</button></td>
            <td>{guard(p.guards_level)}</td><td><Progress value={p.points} target={cycle.points_target}/></td>
            <td><Progress value={p.forest} target={cycle.forest_target}/></td>
            <td><Progress value={p.ragnarok} target={cycle.ragnarok_target}/></td>
            <td>{p.ancients_score===null?'—':format(p.ancients_score)}</td><td>{format(p.ancients)}</td>
            <td>{p.vault_status==='raided'?'Raided':p.vault_status==='built'?'Built':'—'}</td><td>{format(p.chests)}</td>
          </tr>)}
        </ReportTable>
        {shown.length===0&&<Empty title="No matching players" text="Add clan members to the roster to see their progress."/>}
      </> : !list.error && <Empty icon={Trophy} title={demo||list.data?'No counting cycles yet':'Loading cycles'} text="Saved cycles appear here once a clan admin sets a date range and targets."/>}
    </section>
    {cycle && <section className="panel report-panel">
      <SectionHead title="Chest breakdown" subtitle="Counts and awarded points by chest name, source and level."/>
      <div className="report-controls"><label>Player <select value={member} onChange={e=>setMember(e.target.value)}>
        <option value="">Entire clan</option>{members.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label></div>
      {detail.data.breakdown.length ? <ReportTable headers={['Chest','Source','Level','Chests','Points']}>
        {detail.data.breakdown.map(r=><tr key={JSON.stringify([r.category,r.source,r.chest_name,r.level])}>
          <td>{r.chest_name}</td><td>{r.source}</td><td>{r.level||'—'}</td><td>{format(r.chests)}</td><td>{format(r.points)}</td>
        </tr>)}
      </ReportTable> : <Empty title="No confirmed chests" text="The breakdown updates as this cycle receives entries."/>}
    </section>}
    {editing&&<CycleForm cycle={editing.id?editing:null} settings={settings} close={()=>setEditing(null)} save={async value=>{
      const result = await api('/cycles'+(editing.id?'/'+editing.id:''),{method:editing.id?'PUT':'POST',body:value});
      setSelected(result.id);setMember('');setEditing(null);list.reload();detail.reload();notify('Cycle saved.');
    }}/>}
  </>;
}

function EventForm({event,categories,save,close}) {
  const [values,setValues] = useState(() => ({
    name:event?.name||'',startsAt:localInput(event?new Date(event.starts_at):new Date()),
    endsAt:localInput(event?new Date(event.ends_at):new Date(Date.now()+86400000)),notes:event?.notes||'',
    chestCategory:event?.chest_category||'',public:Boolean(event?.public),
    summonCount:event?.summon_count??'',battleMinutes:event?.battle_minutes??'',
    targets:Object.entries(event?.targets||{}).map(([level,points])=>level+'='+points).join('\n'),
  }));
  const update=(key,value)=>setValues({...values,[key]:value});
  return <ReportForm title={event?'Edit clan event':'Schedule a clan event'} close={close} onSubmit={()=>{
    const targets={};
    for (const line of values.targets.split('\n').filter(x=>x.trim())) {
      const match=line.trim().match(/^(?:G)?(\d+)\s*=\s*(\d+)$/i);
      if (!match || Object.hasOwn(targets,Number(match[1]))) throw new Error('Enter one unique Guardsmen level and target per line, such as G6=600000.');
      targets[Number(match[1])]=Number(match[2]);
    }
    return save({...values,targets,startsAt:new Date(values.startsAt).toISOString(),endsAt:new Date(values.endsAt).toISOString(),
      summonCount:values.summonCount===''?null:Number(values.summonCount),battleMinutes:values.battleMinutes===''?null:Number(values.battleMinutes),
    });
  }}>
    <Field label="Event name"><input required maxLength={100} placeholder="Rise of the Ancients" value={values.name} onChange={e=>update('name',e.target.value)}/></Field>
    <ReportDates values={values} setValues={setValues}/>
    <div className="form-grid">
      <Field label="Summons"><input type="number" min="0" max="100" value={values.summonCount} onChange={e=>update('summonCount',e.target.value)}/></Field>
      <Field label="Minutes per fight"><input type="number" min="0" max="1440" value={values.battleMinutes} onChange={e=>update('battleMinutes',e.target.value)}/></Field>
    </div>
    <Field label="Tracked chest category"><select value={values.chestCategory} onChange={e=>update('chestCategory',e.target.value)}>
      <option value="">Choose a category (optional)</option>
      {categories.map(c=><option key={c}>{c}</option>)}
    </select></Field>
    <Field label="Points targets" hint="One Guardsmen level and target per line. Example G6=600000.">
      <textarea rows="3" value={values.targets} onChange={e=>update('targets',e.target.value)}/>
    </Field>
    <Field label="Instructions and summon times"><textarea rows="3" maxLength={1200} value={values.notes} onChange={e=>update('notes',e.target.value)}/></Field>
    <label className="checkbox-label"><input type="checkbox" checked={values.public} onChange={e=>update('public',e.target.checked)}/> Publish event and results on the public report</label>
  </ReportForm>;
}

function ScoresForm({event,save,close}) {
  const [value,setValue]=useState('');
  return <ReportForm title={'Import results for '+event.name} close={close} label="Save results" onSubmit={()=>{
    const rows=value.split(/\r?\n/).filter(line=>line.trim()).map((line,i)=>{
      const [player,points,level,vault,...extra] = line.split(/\t|\|/).map(x=>x.trim());
      if (!player || !/^\d+$/.test(points||'') || (level && !/^G?\d+$/i.test(level)) || extra.length) throw new Error('Check the format on row '+(i+1)+'.');
      return {player,score:Number(points), ...(level?{guardsLevel:Number(level.replace(/^g/i,''))}:{}), ...(vault?{vaultStatus:vault.toLowerCase()}:{} )};
    });
    return save(rows);
  }}>
    <Field label="Player results" hint="One row per player. Separate columns with tabs or |. Guards and vault status are optional.">
      <textarea rows="8" required value={value} placeholder="Player name | 600000 | G6 | raided" onChange={e=>setValue(e.target.value)}/>
    </Field>
    <p>Enter whole numbers. Vault status can be unknown, built or raided. Saving a row updates that player’s result for this event.</p>
  </ReportForm>;
}

export function Events({workspace,notify}) {
  const {settings,admin,demo,catalog} = workspace;
  const list=useReport('/events',demo);
  const [selected,setSelected]=useState('');
  const [editing,setEditing]=useState(null);
  const events=list.data?.events ?? [];
  const id=selected || events.find(e=>phase(e)==='Active')?.id || events[0]?.id;
  const detail=useReport(id?'/events/'+id:'',demo);
  const event=detail.data?.event;
  const categories=[...new Set(['Ancients','Seasonal Store','Ragnarök Shop',...catalog.map(r=>r.category).filter(Boolean),event?.chest_category].filter(Boolean))].sort();
  const chestCounts=new Map((detail.data?.chestCounts||[]).map(row=>[row.player_id,row]));
  const rows=(detail.data?.results||[]).map(row=>({...row,chests:chestCounts.get(row.player_id)?.chests||0}));
  const resultIds=new Set(rows.map(row=>row.player_id));
  for (const row of chestCounts.values()) {
    if (!resultIds.has(row.player_id)) rows.push({...row,score:null,guards_level:0,vault_status:'unknown',target:null});
  }
  return <>
    <section className="panel report-panel">
      <SectionHead title="Clan events" subtitle="Browse upcoming, active and completed events."
        action={admin&&!demo&&<Button icon={Plus} onClick={()=>setEditing({type:'event'})}>Schedule event</Button>}/>
      <ErrorMessage>{list.error || detail.error}</ErrorMessage>
      {events.length > 0 && <div className="report-events">
        {events.map(e=><button key={e.id} className={e.id===id?'chosen':''} onClick={()=>setSelected(e.id)}>
          <strong>{e.name}</strong><span>{dateLabel(e.starts_at,settings.timezone)}</span>
          <Badge variant={e.public?phase(e)==='Active'?'green':'neutral':'amber'}>{e.public?phase(e):'Draft'}</Badge>
        </button>)}
      </div>}
      {!events.length&&!list.error&&<Empty icon={Radio} title={demo||list.data?'No events scheduled':'Loading events'} text="Published clan events and their results appear here."/>}
    </section>
    {event&&<section className="panel report-panel">
      <SectionHead title={event.name} subtitle={dateLabel(event.starts_at,settings.timezone)+' – '+dateLabel(event.ends_at,settings.timezone)}
        action={admin&&<div className="inline-actions">
          <Button icon={Pencil} variant="secondary" onClick={()=>setEditing({type:'event',event})}>Edit event</Button>
          <Button icon={Plus} onClick={()=>setEditing({type:'scores',event})}>Import results</Button>
        </div>}/>
      <div className="report-event-info">
        {event.summon_count!=null&&<Badge>{event.summon_count} summons</Badge>}
        {event.battle_minutes!=null&&<Badge>{event.battle_minutes} min per fight</Badge>}
        {Object.entries(event.targets).map(([level,pts])=><Badge key={level} variant="neutral">G{level} · {format(pts)} pts</Badge>)}
        {event.notes&&<p>{event.notes}</p>}
      </div>
      {rows.length?<ReportTable headers={['Player','Guards','Event points','Vault','Event chests']}>
        {rows.map(r=><tr key={r.player_id}><td>{r.name}</td><td>{guard(r.guards_level)}</td>
          <td>{r.score==null?'—':<Progress value={r.score} target={r.target}/>}</td>
          <td>{r.vault_status==='unknown'?'—':r.vault_status==='built'?'Built':'Raided'}</td>
          <td>{event.chest_category?format(r.chests):'—'}</td></tr>)}
      </ReportTable>:<Empty title="No results yet" text="Event points appear after results are entered. Confirmed chests from the selected category update automatically."/>}
    </section>}
    {editing?.type==='event'&&<EventForm event={editing.event} categories={categories} close={()=>setEditing(null)} save={async value=>{
      const key=editing.event?.id;
      const result=await api('/events'+(key?'/'+key:''),{method:key?'PUT':'POST',body:value});
      setSelected(result.id);setEditing(null);list.reload();detail.reload();notify('Event saved.');
    }}/>}
    {editing?.type==='scores'&&<ScoresForm event={editing.event} close={()=>setEditing(null)} save={async rows=>{
      await api('/events/'+editing.event.id+'/results',{method:'PUT',body:{rows}});
      setEditing(null);detail.reload();notify('Event results saved.');
    }}/>}
  </>;
}

export function PointsCatalog({workspace,onEdit,onImport}) {
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState('');
  const [includeArchived,setIncludeArchived]=useState(false);
  const eligible = workspace.catalog.filter(rule=>rule.active || (workspace.admin && includeArchived));
  const categories = [...new Set(eligible.map(rule=>rule.category).filter(Boolean))].sort();
  const visible = eligible.filter(rule => (!category || category===rule.category) &&
    [rule.match_name||rule.name,rule.source,rule.category,rule.level].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  visible.sort((a,b) => (a.category||'~').localeCompare(b.category||'~') || a.level-b.level ||
    (a.match_name||a.name).localeCompare(b.match_name||b.name));
  return <section className="panel report-panel">
    <SectionHead title="Chest scoring rules" subtitle="Find a chest by name, source, category, or level."
      action={workspace.admin&&!workspace.demo&&!workspace.warCatalogLoaded&&<Button variant="secondary" onClick={onImport}>Load WAR rules</Button>}/>
    <div className="report-controls">
      <label className="search-box"><Search size={16}/><input aria-label="Search points rules" placeholder="Search scoring rules…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <label>Category <select value={category} onChange={e=>setCategory(e.target.value)}><option value="">All categories</option>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
      {workspace.admin&&<label className="checkbox-label"><input type="checkbox" checked={includeArchived} onChange={e=>setIncludeArchived(e.target.checked)}/>Show archived</label>}
    </div>
    <p className="report-summary">{format(visible.length)} rules</p>
    {visible.length ? <ReportTable headers={['Category','Source','Chest / rule','Level','Points',...(workspace.admin?['Action']:[])]}>
      {visible.map(rule=><tr key={rule.id}><td>{rule.category||'General'}</td><td>{rule.source}</td>
        <td>{rule.match_name||rule.name}{!rule.active&&<> <Badge variant="neutral">Archived</Badge></>}</td>
        <td>{rule.level||'—'}</td><td>{format(rule.points)}</td>
        {workspace.admin&&<td><Button variant="quiet" icon={Pencil} onClick={()=>onEdit(rule)}>Edit</Button></td>}</tr>)}
    </ReportTable> : <Empty title="No matching rules" text="Try a different search or category."/>}
  </section>;
}
