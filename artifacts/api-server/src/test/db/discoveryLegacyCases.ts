/** Fixed synthetic inputs for the mounted PostgREST lab and the v2 EvidenceStore replay. */
import { createHash } from 'node:crypto';

function key(label: string) {
  return createHash('sha256').update('discovery-legacy-lab:' + label).digest('hex');
}
function id(label: string) {
  const hash = key(label);
  return [hash.slice(0,8),hash.slice(8,12),'4'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-');
}

export const legacyActor = id('viewer');
export const historicalActor = id('historical-viewer');
export function historicalKeys(action: string, format: string) {
  const label = 'past-'+action+'-'+format;
  return {item:id(label),rank:id(label+'-rank'),event:id(label+'-event'),session:id(label+'-session'),
    token:format === 'bare' ? null : key(label+'-rid').slice(0,22)};
}
export const actionTime = 1797508800;
export const legacyCases = (['save','trip_add'] as const).flatMap(action => [
  // The pre-489d26b8a writer supplied neither a serve point nor a stamped ID.
  // A later column without a point is schema-admissible but not a known writer.
  {kind:'historical', claimed:false, token:false, visible:null, accept:false},
  {kind:'no-event-key', claimed:false, token:false, visible:null, accept:false},
  {kind:'json-only', claimed:true, token:false, visible:null, accept:false},
  {kind:'token-unseen', claimed:true, token:true, visible:null, accept:false},
  {kind:'token-keyless', claimed:false, token:true, visible:actionTime-1, accept:false},
  {kind:'stamp-other', claimed:true, token:true, visible:null, accept:false},
  {kind:'delayed', claimed:true, token:true, visible:null, accept:false},
  {kind:'wrong-session', claimed:true, token:true, visible:actionTime-1, accept:false},
  {kind:'visible', claimed:true, token:true, visible:actionTime-1, accept:true},
  {kind:'same-second', claimed:true, token:true, visible:actionTime, accept:true},
  {kind:'newer-unseen', claimed:true, token:true, visible:actionTime-1, accept:true},
  {kind:'feed-unseen', claimed:true, token:true, visible:null, accept:false},
  {kind:'feed-visible', claimed:true, token:true, visible:actionTime-1, accept:true},
  {kind:'feed-wrong-session', claimed:true, token:true, visible:actionTime-1, accept:false},
].map(test => {
  const name = action + '-' + test.kind;
  const item = id(name+'-item'), token = key(name+'-r').slice(0,22), session = id(name+'-s');
  const nextSession = id(name+'-later'), event = id(name+'-event'), nextToken = key(name+'-r2').slice(0,22);
  const selected = {
    id:id(name+'-rank'), session, served:actionTime-30, visible:test.visible,
    token:test.token ? token : null, features: test.kind.startsWith('feed-') ? {servePoint:7}
      : test.kind === 'json-only' ? {recommendationId:token} : {quality:0.5},
  };
  const other = {id:id(name+'-rank2'), session:nextSession, served:actionTime-15,
    visible:test.kind === 'stamp-other' ? actionTime-2 : null, token:nextToken, features:{servePoint:7}};
  return {name, actor:legacyActor, item, action, now:actionTime, expected:test.accept, kind:test.kind,
    selected, other, includeOther:test.kind === 'stamp-other' || test.kind === 'newer-unseen',
    request: {surface:'discovery', item_id:item, outcome:action,
      ...(test.claimed ? {recommendation_id:token, session_id:test.kind.endsWith('wrong-session') ? nextSession : session} : {}),
      ...(test.kind === 'no-event-key' ? {} : {client_event_id:event})}};
}));
