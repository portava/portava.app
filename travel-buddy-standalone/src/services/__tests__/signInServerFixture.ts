/**
 * A small sign-in server for suites that run the installed sign-in library. It knows which logins are alive, can be out
 * of reach and can keep one answer back. Import it before anything that loads lib/supabase.ts, which reads the address
 * once. Jest gives every test file its own settings and globals, so nothing has to be put back.
 */
export const api = 'https://leaving.invalid';
Object.assign(process.env, { EXPO_PUBLIC_SUPABASE_URL: api, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only', EXPO_PUBLIC_API_BASE_URL: api });

type Login = { user: string; id: string; refresh: string; alive: boolean };
/** `held`: the first request with this in its path is not answered before `release`. */
type Held = { path: string; release?: () => void };
const fresh = () => ({ logins: [] as Login[], asked: [] as string[], offline: false, held: undefined as Held | undefined });
export const server = fresh();
export const resetServer = () => { Object.assign(server, fresh()); };
export const logouts = () => server.asked.filter(request => request.includes('/logout'));

let made = 0; // no two logins are alike, also after a reset
const part = (value: object) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function granted(login: Login): Response {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const access_token = [{ alg: 'HS256', typ: 'JWT' }, { sub: login.user, session_id: login.id, exp: expires_at }, {}].map(part).join('.');
  return json({ access_token, refresh_token: login.refresh, expires_at, expires_in: 3600, token_type: 'bearer', user: { id: login.user } });
}

function answer(path: string, init: RequestInit): Response {
  if (path.startsWith('/api/')) return json({ crewSharesInView: [] });
  if (path.startsWith('/rest/')) return json([]);
  if (path.includes('grant_type=password')) {
    const user = String(JSON.parse(String(init.body)).email).split('@')[0];
    const id = `${user}-${made += 1}`;
    const login = { user, id, refresh: `renew-${id}`, alive: true };
    server.logins.push(login);
    return granted(login);
  }
  if (path.includes('grant_type=refresh_token')) {
    const login = server.logins.find(known => known.refresh === JSON.parse(String(init.body)).refresh_token);
    if (!login?.alive) return json({ code: 'refresh_token_not_found' }, 400);
    login.refresh += '+';
    return granted(login);
  }
  const claims = String(new Headers(init.headers).get('Authorization')).split('.')[1];
  const { session_id } = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/')));
  const login = server.logins.find(known => known.id === session_id);
  if (!login?.alive) return json({ error_code: 'session_not_found' }, 403);
  if (!path.includes('/logout')) return json({ id: login.user });
  const everywhere = path.endsWith('scope=global');
  for (const known of server.logins) if (known === login || (everywhere && known.user === login.user)) known.alive = false;
  return new Response(null, { status: 204 });
}

async function fetch(url: string, init: RequestInit = {}): Promise<Response> {
  const path = url.slice(api.length);
  server.asked.push(`${init.method ?? 'GET'} ${path}`);
  if (server.offline) throw new TypeError('Network request failed');
  const { held } = server;
  if (held && !held.release && path.includes(held.path)) {
    await new Promise<void>((resolve, reject) => {
      held.release = resolve;
      // As on a phone: the rejection comes a moment after the abort.
      init.signal?.addEventListener('abort', () => { setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), 0); });
    });
  }
  return answer(path, init);
}
// A phone has this package in place of Node's own classes.
const { AbortController, AbortSignal } = require('abort-controller') as Pick<typeof globalThis, 'AbortController' | 'AbortSignal'>;
Object.assign(global, { fetch, AbortController, AbortSignal });
