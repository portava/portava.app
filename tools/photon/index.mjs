// Build the subset of a Photon 1.x dump used by Discovery. Input is the
// decompressed JSONL stream. No user data or network access is needed here.
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const source = readFileSync(new URL('../../artifacts/api-server/src/lib/discoveryPhoton.ts', import.meta.url), 'utf8');
const tags = new Set([...source.matchAll(/^  [a-z_]+: '([a-z_: ]+)',/gm)].flatMap(m => m[1].split(' ')));
if (tags.size < 30) throw Error('Missing Discovery categories');
const keys = new Set([...tags].map(t => t.split(':')[0]));
const tiles = new Map(), seen = new Set();
let date;
// Only LF delimits JSONL. Some place names contain Unicode line separators.
async function* lines() {
  let rest = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    const batch = (rest + chunk).split('\n');
    rest = batch.pop();
    yield* batch;
  }
  if (rest) yield rest;
}
for await (const line of lines()) {
  if (!line.trim()) continue;
  if (!date) {
    const meta = JSON.parse(line);
    if (meta.type !== 'NominatimDumpFile' || meta.content.generator !== 'photon') throw Error('Expected a Photon dump');
    date = new Date(meta.content.data_timestamp).toISOString().slice(0,10);
    continue;
  }
  const key = line.match(/"osm_key":"([a-z_]+)"/)?.[1];
  if (!keys.has(key)) continue;
  const { type, content } = JSON.parse(line);
  if (type !== 'Place') continue;
  for (const row of content) {
    const {object_type: kind, object_id: id, centroid, osm_key, osm_value} = row;
    const tag = osm_key + ':' + osm_value;
    const name = row.name?.name?.trim();
    if (!tags.has(tag) || !Array.isArray(centroid) || !name || name.length>250 ||
        !['N','R','W'].includes(kind) || !Number.isSafeInteger(id) || id<=0) continue;
    const [x,y]=centroid;
    if (!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>180||Math.abs(y)>90) continue;
    const k = kind + id + tag;
    if (seen.has(k)) continue;
    seen.add(k);
    const tile = Math.floor(y*4) + '/' + Math.floor(x*4);
    if (!tiles.has(tile)) tiles.set(tile, []);
    tiles.get(tile).push([kind,id,x,y,tag,name]);
  }
}
if (!date || !seen.size) throw Error('Empty Photon input');
const sorted = [...tiles].sort(([a],[b]) => a<b?-1:a>b?1:0);
const compressed = sorted.map(([key, rows]) => [key, gzipSync(JSON.stringify(rows), {level:9}).toString('base64')]);
const result = '// Generated from Photon by tools/photon/index.mjs. © OpenStreetMap contributors, ODbL 1.0.\n' +
  'export const dataDate = ' + JSON.stringify(date) + ';\n' +
  'export const tiles: Record<string,string> = ' + JSON.stringify(Object.fromEntries(compressed),null,1) + ';\n';
writeFileSync(new URL('../../supabase/functions/discovery-photon/tiles.ts',import.meta.url),result);
console.log({date,places:seen.size,tiles:tiles.size,size:result.length,sha256:createHash('sha256').update(result).digest('hex')});
