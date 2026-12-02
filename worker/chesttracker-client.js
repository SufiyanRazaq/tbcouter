const apiOrigin = 'https://api.chesttracker.com';
const requestTimeout = 12000;
const maxPageSize = 100;
const memberIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export class ChestTrackerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChestTrackerError';
  }
}

const nonempty = value => typeof value === 'string' && value.trim() !== '';
const trimSecret = value => typeof value === 'string' ? value.trim() : '';
const tokenValid = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
const accountConfigured = env => nonempty(env.CHESTTRACKER_EMAIL)
  && nonempty(env.CHESTTRACKER_PASSWORD)
  && memberIdPattern.test(trimSecret(env.CHESTTRACKER_MEMBER_ID));

export function chestTrackerCredentialsReady(env) {
  return accountConfigured(env) || tokenValid(trimSecret(env.CHESTTRACKER_TOKEN));
}

async function requestJson(fetcher, url, { token, payload } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (payload) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetcher(url, {
      method: payload ? 'POST' : 'GET',
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeout),
    });
  } catch {
    throw new ChestTrackerError('ChestTracker could not be reached. Try syncing again.');
  }

  if (response.status === 401 || response.status === 403) {
    throw new ChestTrackerError('ChestTracker rejected access. Check the integration account and clan membership.');
  }
  if (response.status === 429) {
    throw new ChestTrackerError('ChestTracker is rate limiting requests. Retry later.');
  }
  if (!response.ok) {
    throw new ChestTrackerError(`ChestTracker returned HTTP ${response.status}.`);
  }

  try { return await response.json(); }
  catch { throw new ChestTrackerError('ChestTracker returned an unreadable response.'); }
}

export async function openChestTracker(env, fetcher = fetch) {
  const canSignIn = accountConfigured(env);
  let token = trimSecret(env.CHESTTRACKER_TOKEN);
  if (canSignIn) {
    const result = await requestJson(fetcher, new URL('/v1/authenticate', apiOrigin), {
      payload: {
        email: env.CHESTTRACKER_EMAIL.trim(),
        password: env.CHESTTRACKER_PASSWORD,
        memberId: env.CHESTTRACKER_MEMBER_ID.trim(),
        remember: false,
      },
    });
    token = result?.authToken;
    if (!tokenValid(token)) throw new ChestTrackerError('ChestTracker did not return a valid session token.');
  } else if (!tokenValid(token)) {
    throw new ChestTrackerError('Configure the ChestTracker credentials in the Worker secrets before syncing.');
  }

  return {
    async page({ from, until, afterId, page = 0, size = maxPageSize }) {
      if (typeof from !== 'string' || typeof until !== 'string' || !Number.isFinite(Date.parse(from))
        || !Number.isFinite(Date.parse(until)) || Date.parse(from) >= Date.parse(until)
        || !Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(size) || size < 1 || size > maxPageSize
        || (afterId != null && !memberIdPattern.test(afterId))) {
        throw new ChestTrackerError('The ChestTracker date window or page is invalid.');
      }

      // A UUID sort breaks ties when a collector writes many rows at the same time.
      const url = new URL('/v1/chests', apiOrigin);
      url.searchParams.append('filter', `createdAt,>=,${new Date(from).toISOString()}`);
      url.searchParams.append('filter', `createdAt,<,${new Date(until).toISOString()}`);
      if (afterId != null) url.searchParams.append('filter', `id,>,${afterId}`);
      url.searchParams.set('sort', 'id,asc');
      url.searchParams.set('page', String(page));
      url.searchParams.set('size', String(size));

      const result = await requestJson(fetcher, url, { token });
      if (!Array.isArray(result) || result.length !== 2 || !Array.isArray(result[0])
        || !Number.isSafeInteger(result[1]) || result[1] < result[0].length
        || result[0].length > size || result[0].some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw new ChestTrackerError('ChestTracker returned an unexpected chest list. The sync checkpoint was kept.');
      }
      return { rows: result[0], total: result[1] };
    },
  };
}
