/** Small transport double. Real locks, grants, policy and rollback are
 * exercised against PostgreSQL in db/tripInviteResponse.db.test.ts. */
interface Fixture {
  trips: Array<{id:string; owner_id:string}>;
  trip_members: Array<{trip_id:string; user_id:string; role:string; status?:string; created_at?:string}>;
  user_interaction_cooldowns?: Array<{user_id:string; target_user_id:string; cooldown_type:string; expires_at:string}>;
  beforeWrite?: () => void;
  failUpdateTables?: Set<string>;
  failDeleteTables?: Set<string>;
  failUpsertTables?: Set<string>;
  failDelete?: boolean;
}
interface Args {
  p_trip:string; p_target:string; p_actor:string; p_action:string;
  p_review:{host:string; created_at:string|null; status:string|null};
}

export function legacyInvitationFixture(s:Fixture) {
  return async (name:string, args:Args) => {
    if (name !== "trip_legacy_invitation_response") return {data:null,error:{code:"unknown_rpc"}};
    const {p_trip:trip, p_actor:actor, p_target:id, p_action:action, p_review:review} = args;
    const before=s.beforeWrite;
    s.beforeWrite=undefined;
    before?.();
    const host=s.trips.find(t=>t.id===trip)?.owner_id;
    const row=s.trip_members.find(m=>m.trip_id===trip && m.user_id===id);
    if (!row || row.role!=="invited" || host!==review.host || actor!==(action==="cancel"?host:id)
        || (row.status??null)!==review.status || (row.created_at??null)!==review.created_at) {
      return {data:{ok:false,reason:"invitation_changed"},error:null};
    }
    if (action==="accept" ? s.failUpdateTables?.has("trip_members") : s.failDelete || s.failDeleteTables?.has("trip_members")) {
      return {data:null,error:{code:"fixture_error"}};
    }
    if (action==="decline") {
      if (s.failUpsertTables?.has("user_interaction_cooldowns")) return {data:null,error:{code:"P4326"}};
      (s.user_interaction_cooldowns??=[]).push({user_id:host,target_user_id:id,cooldown_type:"trip_invite",
        expires_at:new Date(Date.now()+48*3600000).toISOString()});
    }
    if (action==="accept") Object.assign(row,{role:"member",status:"accepted"});
    else s.trip_members.splice(s.trip_members.indexOf(row),1);
    return {data:{ok:true,action,user_id:id,trip_id:trip},error:null};
  };
}
