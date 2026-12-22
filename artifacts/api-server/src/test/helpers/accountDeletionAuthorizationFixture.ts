/** Unit transport fixture for an explicitly prepared admin deletion request.
 * The real authorization, concurrency and FK cascade contract is proved by
 * db/accountRecovery.db.test.ts. This fixture keeps legacy cascade assertions
 * exercising their domain writes rather than stopping at authorization. */
export const PERMANENT_DELETION_TEST_OPTIONS = {
  actorId: 'aaaaaaaa-0000-4000-8000-000000000001',
  generation: 'bbbbbbbb-0000-4000-8000-000000000001',
  reason: 'Synthetic admin-authorized permanent deletion',
};
type Row = Record<string, any>;
/** What PostgREST says about a function that the database does not have. */
export const NOT_INSTALLED = { code: 'PGRST202', message: 'synthetic: not there' };
export function accountDeletionAuthorizationFixture(rows: Record<string, Row[]>, userId: string) {
  rows.user_deletion_requests ??= [{ user_id: userId, status: 'pending' }];
  for (const [index, row] of rows.user_deletion_requests.entries()) Object.assign(row, {
    deletion_request_id: row.deletion_request_id ?? `cccccccc-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    recovery_generation: row.recovery_generation ?? PERMANENT_DELETION_TEST_OPTIONS.generation,
    retry_count: row.retry_count ?? 0,
  });
  return (name: string, args: Row): { data: unknown; error: null | typeof NOT_INSTALLED } | undefined => {
    if (['account_deletion_terminal_ready', 'account_deletion_rules_ready', 'account_deletion_checks_ready'].includes(name)) return { data: true, error: null };
    if (name === 'account_trail_payment_open') return { data: false, error: null };
    // The rule for declined bookings (4409) runs in accountDeletionInterruption.db.test.ts, on the real database.
    if (['declined_bookings_to_erase', 'erase_declined_bookings'].includes(name)) return { data: null, error: NOT_INSTALLED };
    if (name === 'claim_account_permanent_deletion') {
      const row = rows.user_deletion_requests!.find(row => row.user_id === args.p_user && row.recovery_generation === args.p_generation);
      if (args.p_protocol !== 1 || args.p_actor !== PERMANENT_DELETION_TEST_OPTIONS.actorId || !args.p_reason?.trim() || !row || !['pending','failed'].includes(row.status)) return { data: { ok: false, error: 'fixture_authorization_refused' }, error: null };
      Object.assign(row, { status: 'executing', execution_token: args.p_token, execution_started_at: row.execution_started_at ?? new Date().toISOString() });
      return { data: { ok: true, requestId: row.deletion_request_id, token: args.p_token }, error: null };
    }
    if (name === 'erase_media_events_for_actor' && args.p_request) {
      const row = rows.user_deletion_requests!.find(row => row.deletion_request_id === args.p_request &&
        row.execution_token === args.p_token && row.user_id === args.p_actor && row.recovery_generation === args.p_generation);
      if (!row || row.status !== 'executing' || row.execution_subject_id || args.p_admin !== PERMANENT_DELETION_TEST_OPTIONS.actorId)
        throw new Error('Invalid event erasure claim');
      row.deleted_counts = { media_events: 0, ...row.deleted_counts };
      return { data: { deleted: 0, more: false }, error: null };
    }
    if (name === 'erase_account_post_comments') {
      const authorized = args.p_content_only ? args.p_request === null && args.p_token === null
        : rows.user_deletion_requests!.some(row => row.deletion_request_id === args.p_request &&
          row.user_id === userId && row.execution_token === args.p_token && row.status === 'executing');
      return { data: authorized && args.p_actor === userId, error: null };
    }
    if (name === 'prepare_account_auth_deletion') {
      const row = rows.user_deletion_requests!.find(row => row.deletion_request_id === args.p_request && row.execution_token === args.p_token);
      if (!row || row.status !== 'executing' || row.execution_subject_id) return { data: false, error: null };
      Object.assign(row, { execution_subject_id: row.user_id, failure_code: 'auth_delete_dispatched',
        deleted_counts: { ...row.deleted_counts, posts: (row.deleted_counts?.posts ?? 0) + args.p_deleted.posts },
        tombstoned_counts: { posts: (row.tombstoned_counts?.posts ?? 0) + args.p_tombstoned.posts },
        policy_version: args.p_policy, worker_version: args.p_worker });
      return { data: true, error: null };
    }
    // This transport has no Auth store: settlement is asked only once the identity is gone.
    if (name === 'lock_recoverable_account_identity') return { data: false, error: null };
    if (name === 'settle_account_auth_deletion') {
      // Transport-only fixture: actual Auth absence, races and current admin
      // authority are proved by accountRecovery.db.test.ts.
      const row = rows.user_deletion_requests!.find(row => row.deletion_request_id === args.p_request);
      if (!row || row.status !== 'executing' || !row.execution_subject_id) return { data: { ok: false, error: 'terminal_dispatch_unverified' }, error: null };
      Object.assign(row, { status: 'completed', user_id: null, execution_subject_id: null, failure_code: 'auth_delete_confirmed' });
      return { data: { ok: true, completed: true, alreadyCompleted: false }, error: null };
    }
    if (name === 'finish_account_deletion_attempt') {
      const row = rows.user_deletion_requests!.find(row => row.deletion_request_id === args.p_request && row.execution_token === args.p_token);
      if (!row) return { data: false, error: null };
      if (args.p_success) return { data: row.status === 'completed' && row.user_id === null, error: null };
      if (row.status !== 'executing' || row.execution_subject_id) return { data: false, error: null };
      Object.assign(row, { status: 'failed', execution_token: null, retry_count: row.retry_count + 1, ...(args.p_worker && { policy_version: args.p_policy, worker_version: args.p_worker }) });
      return { data: true, error: null };
    }
    return undefined;
  };
}

/** Run the old transport's interest probes and write hooks inside the simulated
 * 4378 call. Real row locks, failures, claim checks and counts are tested in PG. */
export async function accountPostFixture(client: { from(table: string): any; rpc(name: string, args: Row): Promise<any> },
  rows: Record<string, Row[]>, args: Row): Promise<{data: Row; error: null}> {
  const request = rows.user_deletion_requests!.find(r => r.deletion_request_id === args.p_request &&
    r.execution_token === args.p_token && r.user_id === args.p_actor && r.status === 'executing');
  if (!request) throw new Error('Invalid post erasure claim');
  const id = args.p_post_id;
  const comments = await client.from('posts_comments').select('id').eq('post_id',id)
    .not('user_id','is',null).neq('user_id',args.p_actor).limit(1);
  if (comments.error) throw new Error('posts_comments unreadable (' + comments.error.message + ')');
  const reports = comments.data?.length ? null : await client.from('moderation_reports')
    .select('id').eq('subject_type','post').eq('subject_id',id).limit(1);
  if (reports?.error) throw new Error('moderation_reports unreadable (' + reports.error.message + ')');
  const keep = Boolean(comments.data?.length || reports?.data?.length);
  const written = keep ? await client.rpc('tombstone_post',{p_post_id:id}) : await client.from('posts').delete().eq('id',id);
  if (written.error) throw new Error(written.error.message);
  request.deleted_counts = { ...request.deleted_counts, posts: (request.deleted_counts?.posts ?? 0) + Number(!keep) };
  request.tombstoned_counts = { posts: (request.tombstoned_counts?.posts ?? 0) + Number(keep) };
  return { data: {postId:id, disposition:keep ? 'tombstoned' : 'deleted'}, error:null };
}
