import { indexedPlaces, regionalTile } from './lookup.ts';
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

type Backup = (...args: [...Parameters<typeof indexedPlaces>, AbortSignal]) =>
  Promise<ReturnType<typeof indexedPlaces>>;

// HeiGIT uses an epoch reset for the daily window and Retry-After for
// shorter throttles. Probe periodically if a reset time is missing.
function delaySeconds(headers: Headers, daily: boolean) {
  const now = Date.now();
  const retry = headers.get('retry-after')?.trim();
  const retryAt = !retry ? 0 : /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  const reset = Number(headers.get('x-ratelimit-reset'));
  const resetAt = daily && Number.isFinite(reset) ? (reset < 1e11 ? reset * 1000 : reset) : 0;
  const until = Math.max(Number.isFinite(retryAt) ? retryAt : 0, resetAt);
  return until > now ? Math.min(86400, Math.ceil((until - now) / 1000)) : daily ? 900 : 60;
}

// Render signs only a bounded, rounded place lookup. The service never
// accepts a caller-supplied endpoint or a free-form search.
export async function handlePhoton(req: Request, keys: string[], heigitKey?: string,
  backup?: Backup): Promise<Response> {
  const reject = (status: number) => new Response(null, { status });
  if (req.method !== 'POST') return reject(405);
  const timestamp = req.headers.get('x-rumazi-time') ?? '';
  const signature = req.headers.get('x-rumazi-signature') ?? '';
  if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 60_000 ||
      !/^[0-9a-f]{64}$/.test(signature)) return reject(401);
  // Gateways may stream the request without a Content-Length header.
  const reader = req.body?.getReader();
  if (!reader) return reject(400);
  let body = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (body.length + chunk.value.length > 768) {
      await reader.cancel();
      return reject(413);
    }
    body += Buffer.from(chunk.value).toString('latin1');
  }
  if (!/^[\x20-\x7e]+$/.test(body)) return reject(400);
  const signed = 'rumazi/discovery-photon/v1\n' + timestamp + '\n' + body;
  if (!keys.some(key => key && timingSafeEqual(
    createHmac('sha256', key).update(signed).digest(), Buffer.from(signature, 'hex')
  ))) return reject(401);

  const query = new URLSearchParams(body);
  const skip = query.has('skip_hosted');
  if (skip) {
    if (query.getAll('skip_hosted').length !== 1 || query.get('skip_hosted') !== '1') return reject(400);
    query.delete('skip_hosted');
  }
  const tags = query.getAll('osm_tag');
  const lat = query.get('lat') ?? '', lon = query.get('lon') ?? '';
  const radius = Number(query.get('radius'));
  if (query.size !== 4 + tags.length || query.get('limit') !== '50' ||
      !/^-?\d{1,2}\.\d{2}$/.test(lat) || Math.abs(Number(lat)) > 90 ||
      !/^-?\d{1,3}\.\d{2}$/.test(lon) || Math.abs(Number(lon)) > 180 ||
      !(radius > 0 && radius <= 50) || tags.length < 1 || tags.length > 10 ||
      !tags.every(tag => /^[a-z_]{1,16}:[a-z_]{1,32}$/.test(tag))) return reject(400);

  const args: Parameters<typeof indexedPlaces> = [Number(lat), Number(lon), radius, tags];
  const local = indexedPlaces(...args);
  const headers = new Headers({'Cache-Control':'no-store'});

  // Share a budget between providers. A quick quota response leaves more
  // time for a cold archive read within the API's 6.5 second deadline.
  const deadline = AbortSignal.timeout(5400);
  // Portugal and catalog requests read the daily spatial index first.
  // The bootstrap extract only wins over missing, failed or older data.
  const regional = local.features.length > 0 || regionalTile(args[0], args[1]);
  async function dailyPlaces() {
    if (!backup) return;
    try {
      const results = await backup(...args, deadline);
      if (!results.features.length || (local.features.length && results.dataDate < local.dataDate)) return;
      headers.set('x-rumazi-provider','protomaps');
      return Response.json(results, {headers});
    } catch {
      console.warn('Place archive unavailable');
      return;
    }
  }
  if (regional || skip) {
    const updated = await dailyPlaces();
    if (updated) return updated;
  }
  if (local.features.length || skip || !heigitKey) return Response.json(local, {headers});

  const url = new URL('https://api.heigit.org/photon/v1/reverse');
  url.search = query.toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: heigitKey, 'User-Agent': 'Rumazi/1.0 (https://rumazi.com; Discovery)' },
      redirect: 'error', signal: AbortSignal.any([deadline,AbortSignal.timeout(2300)]),
    });
    const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
    if (response.ok) {
      // The last successful response still belongs to the caller.
      if (exhausted) headers.set('x-rumazi-hosted-retry', String(delaySeconds(response.headers, true)));
      headers.set('Content-Type','application/json');
      headers.set('x-rumazi-provider','heigit');
      return new Response(response.body, {headers});
    }
    const denied = response.status === 403;
    const detail = denied ? await response.text() : '';
    if (!denied) await response.body?.cancel();
    const daily = exhausted || (denied && /quota exceeded|daily limit/i.test(detail));
    const pause = delaySeconds(response.headers, daily);
    headers.set('x-rumazi-hosted-retry', String(pause));
    console.warn('Hosted Photon unavailable', response.status, daily ? 'quota' : 'request');
  } catch {
    headers.set('x-rumazi-hosted-retry', '30');
  }
  // A failed regional request already tried the archive within this budget.
  if (!regional) {
    const alternate = await dailyPlaces();
    if (alternate) return alternate;
  }
  return Response.json(local, {headers});
}
