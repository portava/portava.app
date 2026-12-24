/**
 * Trust Admin — API service layer
 *
 * Thin fetch wrappers over /api/admin/trust/* routes.
 * All calls require an authenticated admin user.
 */
import { z } from 'zod';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts'; import { tr } from '../i18n/index.ts';

const base = '/api/admin/trust/';
const id = z.string().uuid();
const numeric = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number)]).pipe(z.number().finite());

async function read<T>(path: string, context: OwnedApiContext, schema: z.ZodType<T, any, any>,
  options: {method?: string; body?: object; headers?: Record<string,string>} = {}): Promise<T> {
  const res = await fetchOwnedApi(base + path, { ...context, ...options });
  if (!res.ok) throw new Error(tr('intel.unableVerifyRecordCheckAccessReload'));
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new Error(tr('intel.theServerResponseIncompleteReloadBefore'));
  return parsed.data;
}

function decision<T>(path: string, body: object, context: OwnedApiContext, receipt: z.ZodType<T, any, any>) {
  return read(path, context, receipt, { method: 'POST', body });
}

const settingKeys = [
  'weight_plan_attendance', 'weight_host_quality', 'weight_communication',
  'weight_respect_safety', 'weight_location_honesty', 'weight_content_quality',
  'weight_community_value', 'weight_guide_accuracy', 'weight_passport_auth',
  'decay_half_life_days', 'level_building_trust', 'level_reliable',
  'level_trusted', 'level_highly_trusted', 'level_city_trusted',
  'daily_cap_plan_attend', 'daily_cap_guide_verify', 'daily_cap_gem_save',
  'weekly_cap_plan_attend', 'weekly_cap_guide_verify', 'weekly_cap_gem_save',
  'gaming_checkin_cluster_limit', 'gaming_mutual_rate_threshold', 'gaming_rapid_jump_points',
] as const;
export type TrustSettingKey = typeof settingKeys[number];

export type TrustReview = z.infer<typeof reviewRow>;
export type TrustUserDetail = z.infer<typeof detailRecord>;
export type TrustEvent = TrustUserDetail['events'][number];
export type TrustRestriction = TrustUserDetail['restrictions'][number];
export type TrustCap = TrustUserDetail['caps'][number];
export type TrustProfile = NonNullable<TrustUserDetail['profile']>;

const reviewRow = z.object({
  id, user_id:id, review_type:z.enum(['event_review','gaming_suspected','admin_override','appeal']),
  status:z.enum(['open','in_progress','resolved','dismissed']), created_at:z.string(),
  source_event_id:id.nullish(), notes:z.string().nullish(), metadata:z.record(z.string(),z.unknown()),
});
const pageNumber = z.number().int().positive();
const totalCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const reviewPage = z.object({reviews:z.array(reviewRow), total:totalCount, page:pageNumber});
const flagPage = z.object({flags:z.array(reviewRow), total:totalCount, page:pageNumber});
function checkPage(rows:TrustReview[], total:number, page:number, requested:number, limit:number, type?:string, status?:string) {
  if (page !== requested || rows.length !== Math.min(limit,Math.max(total-(page-1)*limit,0))
    || new Set(rows.map(r=>r.id)).size!==rows.length
    || rows.some(row=>(type && row.review_type!==type) ||
      (status ? row.status!==status : !['open','in_progress'].includes(row.status)))) {
    throw new Error(tr('intel.theReviewQueueChangedReloadBeforeContinuing'));
  }
}

export async function fetchReviews(opts: {page?: number; limit?: number; type?: string; status?: string} = {},
  context: OwnedApiContext = {}) {
  const { page=1, limit=50 }=opts;
  const params=new URLSearchParams({page:String(page),limit:String(limit)});
  if (opts.type) params.set('type',opts.type);
  if (opts.status) params.set('status',opts.status);
  const result=await read('reviews?'+params,context,reviewPage);
  checkPage(result.reviews,result.total,result.page,page,limit,opts.type,opts.status);
  return result;
}

export async function fetchGamingFlags(limit=50, page=1, context: OwnedApiContext = {}) {
  const result=await read(`gaming-flags?limit=${limit}&page=${page}`,context,flagPage);
  checkPage(result.flags,result.total,result.page,page,limit,'gaming_suspected');
  return result;
}

export async function markGamingFlagReviewed(reviewId:string, notes?:string, context: OwnedApiContext = {}) {
  return decision(`gaming-flags/${id.parse(reviewId)}/mark-reviewed`,{notes},context,
    z.object({ok:z.literal(true),reviewId:z.literal(reviewId),status:z.literal('dismissed')}));
}

// A failed cap read cannot establish that there are no active caps. Do not
// permit a decision until the complete record can be retrieved.
const detailRecord=z.object({
  userId:id, capsUnavailable:z.literal(false),
  profile:z.object({userId:id, overall_score:numeric.nullable(), public_level:z.string().nullable(),
    categories:z.record(z.string(),numeric.nullable()), capsApplied:z.array(z.string()).optional()}).nullable(),
  caps:z.array(z.object({id,category:z.string(),ceilingScore:numeric,reasonCode:z.string(),
    expiresAt:z.string().nullable(),createdAt:z.string()})),
  restrictions:z.array(z.object({id,restriction_type:z.string(),reason:z.string().nullable(),
    expires_at:z.string().nullable(),lifted_at:z.string().nullable(),created_at:z.string()})),
  events:z.array(z.object({id,event_type:z.string(),category:z.string(),delta:numeric,severity:z.string(),
    status:z.string(),created_at:z.string(),metadata:z.record(z.string(),z.unknown()).nullish(),source_type:z.string().nullish()})),
  openReviews:z.array(reviewRow.pick({id:true,review_type:true,status:true,metadata:true,created_at:true})),
});
export async function fetchUserTrustDetail(userId:string, accessReason:string, context:OwnedApiContext={}) {
  if (!accessReason.trim()) throw new Error(tr('intel.enterAnAccessReason'));
  const result=await read('users/'+id.parse(userId),context,detailRecord,{headers:{'X-Admin-Access-Reason':accessReason.trim()}});
  if (result.userId!==userId || (result.profile && result.profile.userId!==userId)
    || [result.events,result.restrictions,result.caps,result.openReviews].some(rows=>new Set(rows.map(row=>row.id)).size!==rows.length))
    throw new Error(tr('intel.theRecordChangedReopenReview'));
  return result;
}

export function confirmTrustEvent(eventId:string, reason:string, context:OwnedApiContext={}) {
  return decision(`events/${id.parse(eventId)}/confirm`,{reason},context,
    z.object({ok:z.literal(true),eventId:z.literal(eventId),status:z.literal('confirmed')}));
}
export function dismissTrustEvent(eventId:string, reason:string, context:OwnedApiContext={}) {
  return decision(`events/${id.parse(eventId)}/dismiss`,{reason},context,
    z.object({ok:z.literal(true),eventId:z.literal(eventId),status:z.literal('dismissed')}));
}
export function applyTrustRestriction(userId:string,restrictionType:string,reason:string,expiresAt?:string|null,context:OwnedApiContext={}) {
  return decision(`users/${id.parse(userId)}/restrict`,{restrictionType,reason,expiresAt:expiresAt??null},context,
    z.object({ok:z.literal(true),userId:z.literal(userId),restrictionType:z.literal(restrictionType),restrictionId:id}));
}
export function liftTrustRestriction(restrictionId:string,targetUser:string,reason:string,context:OwnedApiContext={}) {
  return decision(`restrictions/${id.parse(restrictionId)}/remove`,{targetUser,reason},context,
    z.object({ok:z.literal(true),restrictionId:z.literal(restrictionId),userId:z.literal(targetUser)}));
}
export function liftTrustCap(userId:string,capId:string,reason:string,context:OwnedApiContext={}) {
  return decision(`users/${id.parse(userId)}/cap/override`,{capId,reason},context,
    z.object({ok:z.literal(true),capId:z.literal(capId)}));
}

const settingsRow=z.object({
  id:z.literal(1),
  ...Object.fromEntries(settingKeys.map(k=>[k,numeric])) as Record<TrustSettingKey,typeof numeric>,
});
export function fetchTrustSettings(context:OwnedApiContext={}) {
  return read('settings',context,z.object({settings:settingsRow}));
}
export async function updateTrustSetting(key:TrustSettingKey,value:number,context:OwnedApiContext={}) {
  if(!Number.isFinite(value) || !settingKeys.includes(key)) throw new Error(tr('intel.invalidSetting'));
  const result=await read('settings/'+key,context,z.object({settings:settingsRow,
    updated:z.object({key:z.literal(key),value:z.literal(value)})}),{method:'PUT',body:{value}});
  if(result.settings[key]!==value) throw new Error(tr('intel.unableConfirmSavedValue'));
  return result;
}
