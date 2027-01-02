/** The companies outside the database, for account-deletion interruption tests:
 * object storage, the Auth service, an identity vendor and a provider that makes
 * pictures. Synthetic and loopback-only; it is not a test file.
 *
 * Everything they have done is one append-only file, flushed before the reply is
 * sent. Opening the same file again gives back the same world, so neither a
 * killed worker nor a restarted provider can make an effect be forgotten. The
 * file is kept apart from the application database on purpose: whether something
 * happened twice is answered by the provider, never by the receipt under test.
 *
 * Every request is written down, applied or not. `applied` means the world
 * changed. A redaction always applies: unlike removing an absent object, the
 * vendors document no idempotency, so a second one counts as a second erasure. */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net'; import { listFolder, objectId } from './storageFolders.js';

export type Effect = 'storage.remove' | 'auth.delete' | 'vendor.redact' | 'generation.remove';
export interface ProviderEntry { kind: Effect | 'storage.put' | 'generation.put'; target: string; applied: boolean; worker: string; refused?: 'refuse' | 'reject' | 'deny' | 'keep' | 'running' }
/** What the provider does with the next matching request. `lost`: it acts and
 * the reply never arrives. `refuse`: it answers 503 and does nothing. `reject`:
 * it answers 429, which is proof that it did nothing. `deny`: the same with a 404,
 * which nobody here can put right. `vague`: it acts, and its 200 does not say what it
 * did. `keep`: it passes over this object and leaves it out of its 200. `running`: it
 * answers 409, because it is still making the picture. */
export interface ProviderFault { kind: Effect; target: string; mode: 'lost' | 'refuse' | 'reject' | 'deny' | 'vague' | 'keep' | 'running' }

export async function openErasureProviders(file: string, deleteIdentity: (id: string) => Promise<boolean>) {
  const entries: ProviderEntry[] = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const objects = new Set<string>(), pictures = new Set<string>(), made = new Set<string>(), ids = new Map<string, string>(), missing = new Set<string>(); let puts = 0;
  const apply = ({ kind, target, applied }: ProviderEntry) => {
    if (kind === 'storage.put') { objects.add(target); ids.set(target, objectId(`${target} ${++puts}`)); } // an upload is a new object, also under an old name
    if (kind === 'storage.remove' && applied) objects.delete(target);
    if (kind === 'generation.put') { pictures.add(target); made.add(target); }
    if (kind === 'generation.remove' && applied) pictures.delete(target);
  };
  entries.forEach(apply);
  const log = openSync(file, 'a');
  const record = (entry: ProviderEntry) => { writeSync(log, `${JSON.stringify(entry)}\n`); fsyncSync(log); entries.push(entry); apply(entry); };
  const faults: ProviderFault[] = [];
  const faultFor = (kind: Effect, target: string) => {
    const at = faults.findIndex(fault => fault.kind === kind && fault.target === target);
    return at < 0 ? undefined : faults.splice(at, 1)[0]!.mode;
  };

  type Reply = { status: number; body: unknown };
  const unavailable: Reply = { status: 503, body: { message: 'Synthetic provider unavailable', error: 'unavailable', statusCode: '503' } };
  async function effect(kind: Effect, targets: string[], worker: string, act: (target: string) => Promise<boolean> | boolean, reply: (applied: string[]) => Reply): Promise<Reply | null> {
    const modes = targets.map(target => faultFor(kind, target)), applied: string[] = [];
    const refused = modes.find(mode => mode === 'refuse' || mode === 'reject' || mode === 'deny' || mode === 'running') as ProviderEntry['refused'];
    if (refused) for (const target of targets) record({ kind, target, applied: false, worker, refused });
    if (refused === 'refuse') return unavailable;
    if (refused === 'deny') return { status: 404, body: { error: { code: 'resource_missing' } } };
    if (refused === 'running') return { status: 409, body: { detail: 'Synthetic picture is still being made' } };
    if (refused) return { status: 429, body: { error: { code: 'rate_limit' } } };
    for (const [index, target] of targets.entries()) {
      if (modes[index] === 'keep') { record({ kind, target, applied: false, worker, refused: 'keep' }); continue; }
      const changed = await act(target);
      record({ kind, target, applied: changed, worker });
      if (changed) applied.push(target);
    }
    return modes.includes('lost') ? null : modes.includes('vague') ? { status: 200, body: { id: applied[0] } } : reply(applied);
  }

  async function handle(method: string, path: string, body: any, worker: string): Promise<Reply | null> {
    const parts = path.split('/').slice(1).map(decodeURIComponent), route = `${method} /${parts.slice(0, 4).join('/')}`;
    if (route === `GET /storage/v1/bucket/${parts[3]}`) return missing.has(parts[3]!) ? { status: 400, body: { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' } } : { status: 200, body: { id: parts[3], name: parts[3], public: false } };
    if (route === 'POST /storage/v1/object/list') return { status: 200, body: missing.has(parts[4]!) ? [] : listFolder([...objects].filter(target => target.startsWith(`${parts[4]}/`)).map(target => target.slice(parts[4]!.length + 1)), body.prefix, body, name => ids.get(`${parts[4]}/${name}`)!) };
    if (route === 'GET /storage/v1/object/info') {
      const name = parts.slice(5).join('/');
      return objects.has(`${parts[4]}/${name}`)
        ? { status: 200, body: { id: '00000000-0000-4000-8000-000000000001', version: 'synthetic', bucket_id: parts[4], name, size: 100 } }
        : { status: 400, body: { statusCode: '404', error: 'not_found', message: 'Object not found', code: 'NoSuchKey' } };
    }
    if (method === 'POST' && path.startsWith('/storage/v1/object/') && parts.length > 4) {
      const target = parts.slice(3).join('/'); record({ kind: 'storage.put', target, applied: true, worker });
      return { status: 200, body: { Id: '00000000-0000-4000-8000-000000000001', Key: target } };
    }
    if (method === 'DELETE' && path.startsWith('/storage/v1/object/') && parts.length === 4) {
      const names: string[] = body.prefixes, bucket = parts[3];
      return effect('storage.remove', names.map(name => `${bucket}/${name}`), worker, target => objects.has(target),
        applied => ({ status: 200, body: applied.map(target => ({ name: target.slice(bucket!.length + 1) })) }));
    }
    if (method === 'DELETE' && path.startsWith('/auth/v1/admin/users/')) {
      let refused: unknown;
      const reply = await effect('auth.delete', [parts[4]!], worker, async id => { try { return await deleteIdentity(id); } catch (error) { refused = error; return false; } }, () => ({ status: 200, body: {} }));
      return refused && reply ? { status: 500, body: { code: 500, error_code: 'unexpected_failure', msg: 'Database error deleting user' } } : reply;
    }
    const redaction = /^\/vendor\/v1\/identity\/verification_sessions\/([^/]+)\/redact$/.exec(path);
    if (method === 'POST' && redaction) return effect('vendor.redact', [redaction[1]!], worker, () => true, () => ({ status: 200, body: { id: redaction[1], redaction: { status: 'redacted' } } }));
    const picture = /^\/generation\/requests\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && picture) return effect('generation.remove', [picture[1]!], worker, target => pictures.has(target), () => (made.has(picture[1]!) ? { status: 200, body: { request_id: picture[1], status: 'deleted' } } : { status: 404, body: { detail: 'Not found' } })); // it says so again for one that was deleted before
    return { status: 501, body: { message: `The synthetic provider does not model ${method} ${path}` } };
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk)).on('end', async () => {
      const type = String(req.headers['content-type'] ?? ''), text = Buffer.concat(chunks).toString();
      const path = new URL(req.url!, 'http://provider.invalid').pathname;
      const reply = await handle(req.method!, path, type.includes('json') && text ? JSON.parse(text) : text, String(req.headers['x-synthetic-worker'] ?? ''))
        .catch(error => ({ status: 500, body: { message: String(error) } }));
      if (!reply) { req.socket.destroy(); return; }
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
    });
  });
  // A worker that stood still on a busy computer would send into a connection that was
  // closed for being idle, and the provider would seem silent in a case that says it is not.
  server.keepAliveTimeout = 0;
  await new Promise<void>((open, failed) => { server.once('error', failed); server.listen(0, '127.0.0.1', open); });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    fail: (kind: Effect, target: string, mode: ProviderFault['mode']) => { faults.push({ kind, target, mode }); },
    put: (target: string) => record({ kind: 'storage.put', target, applied: true, worker: 'fixture' }),
    /** The provider has a picture that it made for this request. */
    picture: (request: string) => record({ kind: 'generation.put', target: request, applied: true, worker: 'fixture' }),
    hasPicture: (request: string) => pictures.has(request),
    /** Buckets that do not exist, or that the worker may not see. Storage says the same for both. */
    missing,
    objectsUnder: (owner: string) => [...objects].filter(target => target.includes(`/${owner}/`)).sort(),
    requests: (kind: Effect, part: string) => entries.filter(entry => entry.kind === kind && entry.target.includes(part)),
    close: async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); closeSync(log); },
  };
}
export type ErasureProviders = Awaited<ReturnType<typeof openErasureProviders>>;
