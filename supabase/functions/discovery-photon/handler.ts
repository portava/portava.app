import { indexedPlaces } from './lookup.ts';
import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

// Render signs only a bounded, rounded place lookup. The service never
// accepts a caller-supplied endpoint or a free-form search.
export async function handlePhoton(req: Request, keys: string[], heigitKey?: string): Promise<Response> {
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
  const tags = query.getAll('osm_tag');
  const lat = query.get('lat') ?? '', lon = query.get('lon') ?? '';
  const radius = Number(query.get('radius'));
  if (query.size !== 4 + tags.length || query.get('limit') !== '50' ||
      !/^-?\d{1,2}\.\d{2}$/.test(lat) || Math.abs(Number(lat)) > 90 ||
      !/^-?\d{1,3}\.\d{2}$/.test(lon) || Math.abs(Number(lon)) > 180 ||
      !(radius > 0 && radius <= 50) || tags.length < 1 || tags.length > 10 ||
      !tags.every(tag => /^[a-z_]{1,16}:[a-z_]{1,32}$/.test(tag))) return reject(400);

  const local = indexedPlaces(Number(lat), Number(lon), radius, tags);
  if (local.features.length || !heigitKey) {
    return Response.json(local, {headers: {'Cache-Control':'no-store'}});
  }
  // Optional hosted Photon for areas outside the local extract. The deployment
  // operator supplies the provider credential. No demo server or open proxy.
  const url = new URL('https://api.heigit.org/photon/v1/reverse');
  url.search = query.toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: heigitKey, 'User-Agent': 'Rumazi/1.0 (https://rumazi.com; Discovery)' },
      redirect: 'error', signal: AbortSignal.timeout(2300),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        return new Response(null, { status: 429, headers: {
          'Retry-After': response.headers.get('retry-after') || '60',
        } });
      }
      console.warn('Photon lookup failed', response.status);
      return reject(502);
    }
    return new Response(response.body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'x-rumazi-provider': 'heigit' },
    });
  } catch {
    return reject(502);
  }
}
