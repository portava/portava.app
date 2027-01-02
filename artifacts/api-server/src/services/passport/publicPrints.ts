import { readableFronts } from './stampStyles.js';
import { readStampPresenceView } from './stampPresenceView.js';
import { resolveProfileVisibility } from '../../lib/profileVisibility.js';

interface Award {
  id: string; stamp_definition_id?: string | null; user_id: string;
  city: string; country: string | null; visibility: string; is_revoked: boolean;
  source_type: string; source_id: string | null;
}

// Explicit postcard decorations reference public prints, never copied style JSON.
// Changing privacy, revoking the award or replacing the print invalidates a pinned URL.
export async function publicPrints(sc: any, userId: string, award?: string) {
  try {
    const {data:profile,error} = await sc.from('profiles')
      .select('id,handle,passport_visibility,is_private,account_status').eq('id',userId).maybeSingle();
    if (error || !profile || profile.id !== userId || !/^[a-z0-9_]+$/i.test(profile.handle ?? '')) return [];
    const audience = await resolveProfileVisibility(sc,null,profile.id,profile);
    if (audience.privacySettingsUnavailable || audience.visibility !== 'full' || audience.privacySettings?.show_stamps === false) return [];
    let query = sc.from('user_stamps').select('id,user_id,city,country,visibility,is_revoked,stamp_definition_id,source_type,source_id,stamp_definitions(slug)')
      .eq('user_id',userId).eq('visibility','public').eq('display_on_passport',true).eq('is_revoked',false);
    if (award) query = query.eq('id',award);
    const rows = await query.order('earned_at',{ascending:false}).limit(award ? 1 : 100);
    if (rows.error || !Array.isArray(rows.data)) return [];
    const eligible: Award[] = rows.data.filter((r:Award)=>r.city?.trim() && r.user_id === userId &&
      r.visibility === 'public' && r.is_revoked === false && (!award || award===r.id));
    const presence = await readStampPresenceView(sc, eligible, undefined, { shownTo: null });
    const visible = eligible.filter(r=>presence.presenceClaimHolds(r) && presence.mayShowPlace(r));
    const styles = await readableFronts(sc,visible,null); // no print of a design that names a closed passport's neighborhood
    return visible.flatMap(r=>{
      const front = styles.get(r.id);
      if (!front) return [];
      return [{
        stampDefinitionId:r.stamp_definition_id ?? r.id, printId:r.id, printRevision:front.styleVersion,
        city:r.city, country:r.country, rarity:null, name:r.city + (front.personalStyle?.district ? ' · '+front.personalStyle.district : ''),
        artworkUrl:'/api/users/'+profile.handle+'/stamps/'+r.id+'/print.png?v='+front.styleVersion,
      }];
    });
  } catch { return []; }
}

/** A share sheet must never fall back to the owner's unfiltered showcase. */
export async function shareableShowcase(sc: any, userId: string, username: string,
    rows: { user_stamp_id: string }[], stamps: Map<string, any>) {
  const {data: profile,error} = await sc.from('profiles')
    .select('id,username,handle,passport_visibility,is_private,account_status').eq('id',userId).maybeSingle();
  if (error || !username || profile?.id !== userId ||
      ![profile.username, profile.handle].some(v => v && v.toLowerCase() === username.toLowerCase())) return [];
  const audience = await resolveProfileVisibility(sc,null,userId,profile);
  if (audience.privacySettingsUnavailable || audience.visibility !== 'full' || audience.privacySettings?.show_stamps === false) return [];
  return rows.flatMap(({user_stamp_id}) => {
    const s = stamps.get(user_stamp_id);
    if (!s?.city?.trim() || s.user_id !== userId || s.visibility !== 'public' ||
        s.display_on_passport !== true || s.is_revoked !== false || !s.presenceClaimHolds) return [];
    return [{ city: s.city, country: s.country, personalStyle: s.front?.personalStyle ?? null }];
  }).slice(0,3);
}
