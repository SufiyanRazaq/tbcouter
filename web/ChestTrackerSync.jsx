import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CloudDownload, ExternalLink, Pause, Play, RotateCcw } from 'lucide-react';
import { api, format } from './api.js';
import { Badge, Button, Empty, ErrorMessage, Field, SectionHead } from './components.jsx';
import './chesttracker.css';

const endpoint = '/integrations/chesttracker';
const deviceTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function SyncTime({ value, timezone, empty = '—' }) {
  if (!value) return empty;
  return <time dateTime={value}>{new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))}</time>;
}

export default function ChestTrackerSync({ demo, timezone, notify, onChange, onReview, onEdit }) {
  const [status, setStatus] = useState(null);
  const [startsAt, setStartsAt] = useState('');
  const [operation, setOperation] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(null);

  const request = useCallback(async (action, body) => {
    if (pending.current && pending.current.action !== 'poll') return;
    if (action === 'poll' && pending.current) return;
    pending.current?.controller.abort();
    const controller = new AbortController();
    pending.current = { action, controller };
    if (action !== 'poll') {
      setOperation(action);
      setError('');
    }
    const updating = action === 'settings' || action === 'sync';
    try {
      const next = await api(endpoint + (action === 'sync' ? '/sync' : ''), {
        method: action === 'sync' ? 'POST' : action === 'settings' ? 'PUT' : 'GET',
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(next);
      setError('');
      if (updating) {
        await onChange();
        if (action === 'settings') notify(next.enabled ? 'Scheduled imports are enabled.' : 'Scheduled imports paused.');
        if (action === 'sync' && !next.lastError) {
          notify(next.running ? 'ChestTracker sync started.' : next.catchingUp ? 'Feed progress saved.' : 'ChestTracker sync complete.');
        }
      }
    } catch (err) {
      if (!controller.signal.aborted && action !== 'poll') setError(err.message);
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        setOperation('');
      }
    }
  }, [notify, onChange]);

  useEffect(() => {
    if (demo) return;
    request('load');
    const timer = setInterval(() => request('poll'), 15000);
    return () => {
      clearInterval(timer);
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [demo, request]);

  if (demo) return <section className="panel"><Empty icon={CloudDownload} title="ChestTracker sync" text="Open the live clan as an admin to configure scheduled imports."/></section>;

  if (!status) return <section className="panel settings-panel" aria-busy={operation === 'load'}>
    <SectionHead title="Connection status" subtitle={operation === 'load' ? 'Checking the connection…' : undefined}/>
    <ErrorMessage>{error}</ErrorMessage>
    {error && <Button type="button" variant="secondary" icon={RotateCcw} onClick={() => request('load')}>Try again</Button>}
  </section>;

  const busy = Boolean(operation) || status.running;
  const canRun = status.enabled && status.configured && !busy;
  const label = status.running ? 'Syncing' : !status.configured ? 'Setup required' : status.enabled ? 'Enabled' : status.startsAt ? 'Paused' : 'Ready to enable';
  const changedRecords = (status.changedRecords || []).slice(0, 10);

  function save(event) {
    event.preventDefault();
    const selectedStart = new Date(startsAt);
    if (!status.startsAt && !Number.isFinite(selectedStart.getTime())) {
      setError('Choose a valid import start date and time.');
      return;
    }
    const start = status.startsAt || selectedStart.toISOString();
    request('settings', { enabled: !status.enabled, startsAt: start });
  }

  return <div className="settings-grid chesttracker-grid">
    <section className="panel settings-panel" aria-label="Connection settings">
      <SectionHead title="Scheduled imports" subtitle="Bring WAR’s saved chest records into Clan Ledger." action={<span role="status"><Badge variant={status.enabled && status.configured ? 'green' : 'neutral'}>{label}</Badge></span>}/>
      <form onSubmit={save}>
        <div className="form-fields">
          {!status.configured && <div className="chesttracker-notice"><AlertTriangle size={16}/><p>Configure the ChestTracker credentials for this clan in the Cloudflare Worker’s secrets.</p></div>}
          {status.startsAt ? <div className="chesttracker-detail">
            <span>Imports start</span>
            <strong><SyncTime value={status.startsAt} timezone={timezone}/></strong>
            <small>{timezone} · This date range is reserved for ChestTracker, including while scheduled imports are paused.</small>
          </div> : <Field label="Import from" hint={`Choose a time after your last manual or live capture entry. Times entered here use ${deviceTimezone}.`}>
            <input type="datetime-local" required value={startsAt} disabled={busy || !status.configured} onChange={event => setStartsAt(event.target.value)}/>
          </Field>}
          <p className="body-copy">Clan Ledger keeps the feed’s chest quantities and scores them using your points library. Unmatched names and chest types go to the review queue.</p>
          <a className="text-action chesttracker-link" href="https://chesttracker.com/docs/api#tag/chests/GET/v1/chests" target="_blank" rel="noreferrer">ChestTracker API documentation <ExternalLink size={13}/></a>
        </div>
        <div className="form-footer chesttracker-actions">
          <Button type="submit" variant={status.enabled ? 'secondary' : 'primary'} icon={status.enabled ? Pause : Play} busy={operation === 'settings'} disabled={busy || (!status.configured && !status.enabled)}>
            {status.enabled ? 'Pause imports' : status.startsAt ? 'Resume imports' : 'Enable imports'}
          </Button>
        </div>
      </form>
    </section>

    <section className="panel settings-panel" aria-label="Import activity">
      <SectionHead title="Latest sync" action={<Button type="button" variant="secondary" icon={RotateCcw} onClick={() => request('load')} disabled={busy}>Refresh status</Button>}/>
      <div className="chesttracker-content">
        <dl className="chesttracker-timestamps">
          <div><dt>Last successful sync</dt><dd><SyncTime value={status.lastSuccessAt} timezone={timezone} empty="Waiting for first sync"/></dd></div>
          {status.running && <div><dt>Current sync started</dt><dd><SyncTime value={status.lastStartedAt} timezone={timezone}/></dd></div>}
          {status.lastFinishedAt && status.lastFinishedAt !== status.lastSuccessAt && <div><dt>Last attempt finished</dt><dd><SyncTime value={status.lastFinishedAt} timezone={timezone}/></dd></div>}
          {status.cursorAt && status.cursorAt > status.startsAt && <div><dt>Feed checked through</dt><dd><SyncTime value={status.cursorAt} timezone={timezone}/></dd></div>}
        </dl>
        {status.lastFinishedAt && <dl className="chesttracker-counts">
          <div><dt>Records read</dt><dd>{format(status.seen)}</dd></div>
          <div><dt>New records</dt><dd>{format(status.imported)}</dd></div>
          <div><dt>For review</dt><dd>{format(status.review)}</dd></div>
        </dl>}
        {status.enabled && status.catchingUp && <p className="chesttracker-progress body-copy">The next sync will continue reading the current date range.</p>}
        {status.quantityChanges > 0 && <div className="chesttracker-progress">
          <div className="chesttracker-notice"><AlertTriangle size={16}/><p>ChestTracker changed the quantity on {format(status.quantityChanges)} saved {status.quantityChanges === 1 ? 'record' : 'records'}. The ledger keeps the quantities from the original import.</p></div>
          {changedRecords.length > 0 && <ul className="chesttracker-changes" aria-label="Recent quantity changes">
            {changedRecords.map(record => <li key={record.entryId}>
              <div>
                <strong>{record.chestName} · {record.playerName}</strong>
                {record.source && <p>{record.source}</p>}
                <p>Original import {format(record.originalQuantity)} · Current feed {format(record.latestQuantity)}</p>
              </div>
              <button type="button" className="text-action" aria-label={`Open ledger entry for ${record.chestName} from ${record.playerName}`} onClick={() => onEdit({ id: record.entryId })}>{record.originalQuantity > 100 ? 'Open first entry' : 'Open entry'}</button>
            </li>)}
          </ul>}
          {changedRecords.length > 0 && status.quantityChanges > changedRecords.length && <p className="small-note">Showing {format(changedRecords.length)} of {format(status.quantityChanges)} changes.</p>}
        </div>}
        {status.lastError && <ErrorMessage>{status.lastError}</ErrorMessage>}
        {error && <ErrorMessage>{error}</ErrorMessage>}
      </div>
      <div className="form-footer chesttracker-actions">
        {status.review > 0 && <Button type="button" variant="quiet" onClick={onReview}>Open review queue</Button>}
        <Button type="button" icon={CloudDownload} busy={operation === 'sync'} onClick={() => request('sync', {})} disabled={!canRun}>Import now</Button>
      </div>
    </section>
  </div>;
}
