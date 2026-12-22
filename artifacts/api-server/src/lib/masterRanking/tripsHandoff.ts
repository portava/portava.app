import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { logger } from '../logger.js';
import { getServiceClient } from '../supabase.js';
import { integer, parseCatalog, parseContext } from './contract.js';
import { rankingDigest, type rankMasterMenu } from './rank.js';
import type { Snapshot, SurfaceRead } from './shadow.js';

type Menu = ReturnType<typeof rankMasterMenu>['result'];
const scalarOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Only called with the server's just-ranked, revalidated snapshot. */
export function issueTripsProposals(snapshot: Snapshot, menu: Menu) {
  const context = parseContext(snapshot.context, true);
  const catalog = new Map(parseCatalog(snapshot.candidates, true).map(c => [c.candidate_id, c]));
  const { now_s, routes, seen_ids, hidden_ids, blocked_creators, ...intent } = context;
  const intent_digest = rankingDigest({ ...intent, requirements: [...intent.requirements].sort(scalarOrder),
    history_interests: intent.personalization_consent ? intent.history_interests : {} });
  return menu.items.map(row => {
    const candidate = catalog.get(row.candidate_id)!;
    const { evidence, ...terms } = candidate;
    const route = routes[candidate.place_id]!;
    const source_digest = rankingDigest({ ...terms, categories: [...terms.categories].sort(scalarOrder),
      allowed_viewers: [...terms.allowed_viewers].sort(scalarOrder),
      verified_requirements: [...terms.verified_requirements].sort(scalarOrder) });
    const route_digest = rankingDigest(route);
    const { candidate_id, proposed_start_s, proposed_end_s, source_revision } = row;
    const { viewer_id, session_id, request_id, party_size, currency } = context;
    const material_digest = rankingDigest({ candidate_id, source_digest, route_digest,
      viewer_id, party_size, currency, proposed_start_s, proposed_end_s });
    return { schema_version: 1, policy_version: menu.policy_version, candidate_id, viewer_id, session_id, request_id,
      intent_digest, source_digest, route_digest, material_digest, source_revision, proposed_start_s, proposed_end_s,
      issued_s: now_s, expires_s: Math.min(integer(now_s + 300), terms.source.valid_until_s, route.valid_until_s),
      proposal_only: true };
  });
}

export async function rememberTripsMenu(scope: SurfaceRead, data: Snapshot, menu: Menu) {
  const db = getServiceClient();
  if (!db || !scope.responseId || !scope.deviceSession) return;
  const proposals = issueTripsProposals(data, menu);
  try {
    const { error } = await db.rpc('issue_event_trips_proposals', {
      v: scope.viewerId, d: scope.deviceSession, b: scope.responseId, proposals, versions: scope.eventVersions ?? {},
    });
    if (error) logger.warn('Trips shadow proposal storage unavailable');
  } catch { logger.warn('Trips shadow proposal storage unavailable'); }
}

export type Selection = { viewer: string; device: string; response: string; item: string };
type Proposal = ReturnType<typeof issueTripsProposals>[number];
export interface TripsJob {
  proposal: Proposal;
  context: Record<string, unknown> & { now_s: number };
  candidate: unknown;
  scenario: Record<string, unknown> & { now: number };
  review: string;
}

async function readJob(s: Selection, now: number): Promise<TripsJob | null> {
  const db = getServiceClient();
  if (!db) throw new Error('Trips owner unavailable');
  const { data, error } = await db.rpc('read_event_trips_proposal', {
    v: s.viewer, d: s.device, b: s.response, i: s.item, at_s: now,
  });
  if (error) throw new Error('Trips owner unavailable');
  return data;
}

declare const __PORTAVA_PACKAGED_API__: boolean;
const worker = fileURLToPath(new URL(typeof __PORTAVA_PACKAGED_API__ !== 'undefined' && __PORTAVA_PACKAGED_API__
  ? './runtime/trips-handoff/evaluate.py' : '../../../runtime/trips-handoff/evaluate.py', import.meta.url));
type Evaluation = { status: 'FEASIBLE' | 'INFEASIBLE' | 'NEEDS_INFORMATION' | 'INVALID';
  proposal_only: true; actual_trips_called: true; trips_source_sha256: string; result: Record<string, unknown> };
type Refusal = { error: string };
let active = 0, workerLimitMs = 5000;
export async function evaluateReviewedTrip(job: TripsJob | {whole_trail: Record<string, unknown>; now: number}): Promise<Evaluation | Refusal> {
  return runTripsWorker<Evaluation>(job,4);
}

type ReplanSummary={status:string;complete:boolean;certificate:string|null;nodes:number;optional?:string[]};
type FundedComparison = {
  // Only the trusted owner can supply the reviewed visits and exposure snapshot.
  read: () => Promise<unknown>;
  refresh: () => Promise<unknown>;
  clock: () => number;
  nodeLimit?: number;
};
export async function shadowReplanReviewedTrip(review:Record<string,unknown>,now:number, options?:FundedComparison) {
  // Leave capacity for interactive reviews. A skipped comparison changes no client result.
  const job = {replan_whole_trail:review,now};
  if (!options) return runTripsWorker<ReplanSummary>(job,1);
  const stale = {error:'FRESH_OPTION_EVIDENCE_REQUIRED'};
  const original = rankingDigest(review);
  const snapshot = await options.read();
  if (options.clock() !== now) return stale;
  if (snapshot===undefined) return runTripsWorker<ReplanSummary>(job,1);
  if (!snapshot) return stale;
  const digest = rankingDigest(snapshot);
  const result = await runTripsWorker<ReplanSummary>({...job,funded_options:snapshot,node_limit:options.nodeLimit??512},1);
  if ('error' in result) return result;
  const [current, refreshed] = await Promise.all([options.read(), options.refresh()]);
  if (!current || !refreshed || rankingDigest(current)!==digest ||
      rankingDigest(refreshed)!==original || options.clock()!==now) return stale;
  return result;
}

async function runTripsWorker<T>(job:unknown,concurrency:number):Promise<T|Refusal> {
  if (active >= concurrency) return { error: 'TRIPS_SHADOW_BUSY' };
  const input = JSON.stringify(job);
  if (Buffer.byteLength(input) > 1024 * 1024) return { error: 'TRIPS_SCENARIO_LIMIT' };
  active++;
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile('python3', ['-I', '-B', worker], { timeout: workerLimitMs, killSignal: 'SIGKILL',
        maxBuffer: 65536, encoding: 'utf8' }, (error, stdout) => {
        if (error) { reject(new Error('Trips evaluator unavailable')); return; }
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid Trips result')); }
      });
      child.stdin!.on('error', () => { /* Completion callback handles a failed worker. */ });
      child.stdin!.end(input);
    });
  } finally { active--; }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
export async function checkSelectedTrip(selection: Selection, read = readJob, now = nowSeconds) {
  const job = await read(selection, now());
  if (!job) return { error: 'MISSING_REVIEWED_SELECTION' };
  const digest = rankingDigest(job);
  const result = await evaluateReviewedTrip(job);
  if ('error' in result) return result;
  const current = await read(selection, now());
  const finalized = now();
  if (!current || rankingDigest(current) !== digest || finalized !== job.context.now_s ||
      finalized >= job.proposal.expires_s) return { error: 'FRESH_PROPOSAL_REQUIRED' };
  return result;
}

/** Tests only: a busy machine can need longer than the product's limit to start Python. null restores the limit. */
export function _setTripsWorkerLimitForTest(ms: number | null): void { workerLimitMs = ms ?? 5000; }
