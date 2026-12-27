import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { bookingOwnerWorld } from "./bookingOwnerWorld.ts";
import { migration, noticesOff, rollback } from "./proposalFixtures.ts";
import { HAVE_DB, asUser, setFlag, command, currentDatabaseUrl, deleteUser, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";

describe("Reviewed trip invitations under the trip lock", {skip: !HAVE_DB && "LOCAL_DB_URL required"}, () => {
  let trip: string, host: string, guest: string;
  let invitation: {host:string; created_at:string; status:string};
  const membership = () => scalar(`SELECT role::text||'/'||status FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`);
  const generation = () => JSON.parse(scalar(`SELECT json_build_object('host','${host}','created_at',created_at,'status',status)
    FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`)!);
  const issue = (type:string, actor:string, payload:object) => command({trip_id:trip,actor_user_id:actor,type,payload});
  const accept = () => issue("ACCEPT_INVITE",guest,{invitation});
  const cancel = () => issue("REMOVE_PARTICIPANT",host,{user_id:guest,invitation});
  const facts = () => scalar(`SELECT json_build_array(version,
    (SELECT count(*) FROM public.trip_events WHERE trip_id='${trip}'),
    (SELECT count(*) FROM public.trip_command_receipts WHERE trip_id='${trip}'),
    (SELECT count(*) FROM public.trip_outbox WHERE trip_id='${trip}')) FROM public.trips WHERE id='${trip}'`);
  function refused(cmd:Record<string,unknown>) {
    const before=facts();
    const result=kernel(cmd);
    assert.equal(result.ok,false,JSON.stringify(result));
    assert.equal(facts(),before,"a refusal must leave version, events, outbox and receipts unchanged");
  }
  beforeEach(() => {
    host = seedUser("ti_host");
    guest = seedUser("ti_guest");
    trip = randomUUID();
    assert.equal(kernel(issue("CREATE_TRIP",host,{title:"Invite",destination_city:"Porto",visibility:"private"})).ok,true);
    assert.equal(kernel(issue("INVITE_PARTICIPANT",host,{user_id:guest})).ok,true);
    invitation=generation();
  });
  afterEach(() => {
    exec(`DELETE FROM public.message_threads WHERE trip_id='${trip}' AND thread_type='trip'`);
    deleteUser(host); deleteUser(guest);
  });

  it("converts explicit pending status to accepted crew and replays the original receipt", () => {
    exec(`UPDATE public.trip_members SET status='invited' WHERE user_id='${guest}'`);
    invitation=generation();
    const cmd=accept();
    const first=kernel(cmd);
    assert.equal(first.ok,true);
    assert.equal(membership(),"member/accepted");
    assert.equal(first.result.status,"accepted");
    const before=facts();
    assert.equal(kernel(cmd).event_id,first.event_id);
    assert.equal(facts(),before);
    refused(cancel());
    assert.equal(membership(),"member/accepted");
    assert.equal(kernel(issue("REMOVE_PARTICIPANT",host,{user_id:guest})).ok,true,"ordinary member removal is separate");
  });
  const legacy = (action:string, actor=action==="cancel"?host:guest, review:object=invitation) =>
    `SELECT public.trip_legacy_invitation_response('${trip}','${actor}','${guest}','${action}',${jsonLiteral(review)})`;
  const respond = (sql:string) => JSON.parse(scalar("SET ROLE service_role; "+sql)!);
  const cooldown = () => scalar(`SELECT expires_at FROM public.user_interaction_cooldowns
    WHERE user_id='${host}' AND target_user_id='${guest}' AND cooldown_type='trip_invite'`);
  async function assertQueuedResponse(holder:string, waiter:string, replay:boolean|"both"=false) {
    const child=spawn("psql",["-X","-qAt","-v","ON_ERROR_STOP=1",currentDatabaseUrl()],{stdio:"pipe"});
    const exit=once(child,"exit");
    let errors="";
    child.stderr.on("data",b=>{errors+=b;});
    try {
      const ready=once(child.stdout,"data",{signal:AbortSignal.timeout(10000)});
      child.stdin.write(`BEGIN; SET LOCAL ROLE service_role; ${holder};\n`);
      const result=JSON.parse(String((await ready)[0]));
      assert.equal(result.ok,true);
      const waiting=spawn("psql",["-X","-qAt","-v","ON_ERROR_STOP=1",currentDatabaseUrl()],{stdio:"pipe"});
      const finished=once(waiting,"close");
      let output="";
      waiting.stdout.on("data",b=>{output+=b;});
      waiting.stderr.on("data",b=>{errors+=b;});
      const tag="cancel_"+randomUUID();
      waiting.stdin.end(`SET application_name='${tag}'; SET statement_timeout='12s'; SET ROLE service_role;
        ${waiter};\n`);
      const deadline=Date.now()+8000;
      while (scalar(`SELECT count(*) FROM pg_stat_activity WHERE application_name='${tag}' AND wait_event_type='Lock'`)!=="1") {
        if (Date.now()>=deadline || waiting.exitCode!==null) assert.fail("no lock wait observed "+errors);
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      child.stdin.end("COMMIT;\n");
      assert.equal((await exit)[0],0,errors);
      assert.equal((await finished)[0],0,errors);
      const second=JSON.parse(output);
      assert.equal(second.ok,replay === "both" || replay);
      if (replay === true) {
        assert.equal(second.duplicate,true);
        assert.equal(second.version,result.version??null);
        assert.equal(second.event_id,result.event_id??null);
      }
    } finally {
      if (!child.stdin.writableEnded) child.stdin.end("ROLLBACK;\n");
      await exit;
    }
  }
  const responseSql = (cmd:Record<string,unknown>, enabled:boolean|null) =>
    `SELECT public.trip_invitation_response_once(${jsonLiteral(cmd)},${enabled===null?"NULL":enabled})`;
  const depart=()=>{
    exec(`UPDATE public.trip_members SET role='co_host',status='left',permissions_version=7
      WHERE trip_id='${trip}' AND user_id='${guest}'`);
    return {role:'co_host',created_at:invitation.created_at,permissions_version:7};
  };
  const sendAgain=(enabled:boolean,departure:object,key:string=randomUUID())=>enabled
    ? `SELECT public.trip_kernel_execute(${jsonLiteral({...issue("INVITE_PARTICIPANT",host,{user_id:guest,departure}),idempotency_key:key})})`
    : `SELECT json_build_object('ok',public.trip_open_return_invite('${trip}','${host}','${guest}','${key}',${jsonLiteral(departure)}))`;
  const history=()=>scalar(`SELECT count(*) FROM public.trip_return_invitations WHERE trip_id='${trip}'`);
  it("keeps departure history service-only and refuses a direct owner delete while inactive",()=>{
    for(const role of ["anon","authenticated","service_role"]){
      const allowed=role==="service_role"?"t":"f";
      for(const signature of ["trip_open_return_invite(uuid,uuid,uuid,text,jsonb)","trip_close_return_invite(uuid,uuid)"])
        assert.equal(scalar(`SELECT has_function_privilege('${role}','public.${signature}','EXECUTE')`),allowed);
      for(const op of ["SELECT","INSERT","UPDATE","DELETE"])
        assert.equal(scalar(`SELECT has_table_privilege('${role}','public.trip_return_invitations','${op}')`),
          ["SELECT","INSERT"].includes(op)?allowed:"f");
    }
    assert.equal(scalar("SELECT relrowsecurity FROM pg_class WHERE oid='public.trip_return_invitations'::regclass"),"t");
    const prior=depart();
    const erase=()=>asUser(host,`DELETE FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${guest}' RETURNING status;`);
    assert.deepEqual(erase(),[]);
    assert.equal(respond(sendAgain(true,prior)).ok,true);
    assert.deepEqual(erase(),[]);
    assert.equal(membership(),"invited/invited");
  });
  for(const enabled of [false,true]){
    const path=enabled?"kernel":"legacy";
    it(path+" cannot repurpose an old receipt, changed generation, retained, removed or declined row",()=>{
      const prior=depart(), before=facts();
      const old=scalar(`SELECT idempotency_key FROM public.trip_command_receipts WHERE trip_id='${trip}' AND command_type='INVITE_PARTICIPANT'`);
      assert.ok(old);
      assert.equal(respond(sendAgain(enabled,prior,old)).ok,false);
      for(const wrong of [{permissions_version:6},{role:"member"},{created_at:"2022-01-01"}])
        assert.equal(respond(sendAgain(enabled,{...prior,...wrong})).ok,false);
      for(const update of ["permissions='{\"access\":\"retained_record_only\"}'","permissions=NULL,status='removed'","status='declined'"]){
        exec(`UPDATE public.trip_members SET ${update} WHERE trip_id='${trip}' AND user_id='${guest}'`);
        assert.equal(respond(sendAgain(enabled,prior)).ok,false);
      }
      assert.equal(facts(),before);
      assert.equal(history(),"0");
    });
    it(path+" renewal and a competing send commit just one pending generation",async()=>{
      const prior=depart();
      await assertQueuedResponse(sendAgain(enabled,prior),sendAgain(!enabled,prior));
      assert.equal(membership(),"invited/invited");
      assert.equal(history(),"1");
      refused(issue("SET_PARTICIPANT_ROLE",host,{role:"co_host",user_id:guest}));
      refused(issue("REMOVE_PARTICIPANT",host,{user_id:guest}));
      refused(accept());
      assert.equal(respond(legacy("accept")).ok,false);
      assert.equal(membership(),"invited/invited");
    });
    it(path+" observes a new wait committed while the invitation was queued",async()=>{
      const prior=depart(), before=facts();
      await assertQueuedResponse(`UPDATE public.trips SET title='Wait' WHERE id='${trip}';
        INSERT INTO public.user_interaction_cooldowns(user_id,target_user_id,cooldown_type,expires_at)
          VALUES ('${host}','${guest}','trip_invite',now()+interval '48 hours');
        SELECT json_build_object('ok',true)`,sendAgain(enabled,prior));
      assert.equal(membership(),"co_host/left");
      assert.equal(history(),"0");
      assert.equal(facts(),before);
    });
    it(path+" preserves history and editor rights on a failed invitation write",()=>{
      const prior=depart(), before=facts();
      const constraint="fail_return_"+randomUUID().replaceAll("-","");
      exec(`INSERT INTO public.plan_editors VALUES ('${trip}','${guest}');
        ALTER TABLE public.trip_members ADD CONSTRAINT ${constraint} CHECK(trip_id<>'${trip}' OR status<>'invited') NOT VALID`);
      try{
        assert.throws(()=>respond(sendAgain(enabled,prior)),new RegExp(constraint));
        assert.equal(history(),"0");
        assert.equal(membership(),"co_host/left");
        assert.equal(facts(),before);
        assert.equal(scalar(`SELECT count(*) FROM public.plan_editors WHERE trip_id='${trip}' AND user_id='${guest}'`),"1");
      }finally{exec(`ALTER TABLE public.trip_members DROP CONSTRAINT ${constraint}`);}
    });
  }
  // Start with an active conversation before the trip departure, not an
  // invitation masquerading as a thread role. Old chat rows have no marker.
  function returnWithChat(t:import("node:test").TestContext, history:boolean) {
    setFlag(t,"telegraph_history_bound_enabled",history);
    const thread=randomUUID();
    const who=`thread_id='${thread}' AND user_id='${guest}'`;
    const row=`trip_id='${trip}' AND user_id='${guest}'`;
    assert.equal(kernel(accept()).ok,true);
    exec(`INSERT INTO message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${trip}','Return','active');
      INSERT INTO message_thread_members(thread_id,user_id,role,notification_level) VALUES ('${thread}','${guest}','member','muted');
      UPDATE trip_members SET status='left',permissions_version=7 WHERE ${row}`);
    assert.equal(scalar(`SELECT trip_access_ended_at=left_at FROM message_thread_members WHERE ${who}`),'t');
    assert.equal(respond(sendAgain(true,{role:'member',created_at:invitation.created_at,permissions_version:7})).ok,true);
    const reply=issue('ACCEPT_INVITE',guest,{invitation:{...generation(),reviewed:true,revision:'c'.repeat(64)}});
    const chooseLeave=`UPDATE message_thread_members SET left_at=clock_timestamp(),trip_access_ended_at=NULL
      WHERE ${who} AND (left_at IS NULL OR trip_access_ended_at IS NOT NULL)
      RETURNING json_build_object('ok',true)`;
    return {thread,who,row,reply,chooseLeave};
  }
  for(const enabled of [false,true]) for(const leaveFirst of [false,true]){
    it(`explicit chat exit survives concurrent trip acceptance kernel=${enabled} leaveFirst=${leaveFirst}`,async t=>{
      const {who,reply,chooseLeave}=returnWithChat(t,true);
      const join=responseSql(reply,enabled);
      const at=scalar(`SELECT left_at FROM message_thread_members WHERE ${who}`);
      assert.ok(at);
      await assertQueuedResponse(leaveFirst?chooseLeave:join,leaveFirst?join:chooseLeave,'both');
      assert.equal(membership(),'member/accepted');
      assert.equal(scalar(`SELECT left_at IS NOT NULL AND trip_access_ended_at IS NULL AND notification_level='muted'
        FROM message_thread_members WHERE ${who}`),'t');
      if (leaveFirst) assert.equal(scalar(`SELECT left_at FROM message_thread_members WHERE ${who}`),at);
      assert.equal(respond(responseSql(reply,null)).duplicate,true);
      assert.throws(()=>exec(`SET ROLE service_role; UPDATE message_thread_members SET left_at=NULL WHERE ${who}`),/cannot be reversed/);
    });
  }
  it("a missing history gate keeps a trip-only exit closed and a stale add cannot outlive removal", t=>{
    const {who,row,thread,reply}=returnWithChat(t,false);
    assert.equal(respond(responseSql(reply,true)).ok,true);
    assert.equal(membership(),'member/accepted');
    assert.equal(scalar(`SELECT left_at IS NOT NULL FROM message_thread_members WHERE ${who}`),'t');
    assert.throws(()=>exec(`SET ROLE service_role; INSERT INTO message_thread_members(thread_id,user_id)
      VALUES ('${thread}','${guest}') ON CONFLICT(thread_id,user_id) DO UPDATE SET left_at=NULL`),/cannot be reversed/);
    exec(`UPDATE trip_members SET status='removed' WHERE ${row};
      DELETE FROM message_thread_members WHERE ${who}`);
    assert.throws(()=>exec(`SET ROLE service_role; INSERT INTO message_thread_members(thread_id,user_id)
      VALUES ('${thread}','${guest}')`),/membership changed/);
    assert.equal(scalar(`SELECT count(*) FROM message_thread_members WHERE ${who}`),'0');
  });
  it("a delayed first chat insert after a return cannot backdate the new interval", t=>{
    const {who,thread,reply}=returnWithChat(t,true);
    const message=randomUUID();
    exec(`DELETE FROM message_thread_members WHERE ${who};
      INSERT INTO messages(id,thread_id,sender_id,body) VALUES ('${message}','${thread}','${host}','While away')`);
    assert.equal(respond(responseSql(reply,true)).ok,true);
    exec(`SET ROLE service_role; INSERT INTO message_thread_members(thread_id,user_id,joined_at)
      VALUES ('${thread}','${guest}',now()-interval '1 day')`);
    assert.equal(scalar(`SELECT joined_at=visible_from_at AND joined_at=trip_return_from_at
      AND joined_at>(SELECT created_at FROM messages WHERE id='${message}')
      FROM message_thread_members WHERE ${who}`),'t');
    assert.equal(asUser(guest,`SELECT count(*) FROM messages WHERE id='${message}'`).at(-1),'0');
    // 2966 restores a cleared timestamp. 4329 also rejects a non-null backdate.
    exec(`UPDATE message_thread_members SET visible_from_at=NULL WHERE ${who}`);
    assert.equal(scalar(`SELECT visible_from_at=trip_return_from_at FROM message_thread_members WHERE ${who}`),'t');
    assert.throws(()=>exec(`UPDATE message_thread_members SET visible_from_at=now()-interval '1 day' WHERE ${who}`),/check constraint/);
  });
  it("resuming a confirmed return opens a new bounded interval and preserves mute", t=>{
    const {who,thread,reply}=returnWithChat(t,true);
    const message=randomUUID();
    exec(`INSERT INTO messages(id,thread_id,sender_id,body) VALUES ('${message}','${thread}','${host}','While away')`);
    assert.equal(respond(responseSql(reply,true)).ok,true);
    assert.equal(scalar(`SELECT left_at IS NULL AND trip_access_ended_at IS NULL AND joined_at=visible_from_at AND joined_at=trip_return_from_at
      AND visible_from_sequence IS NOT NULL AND visible_until_sequence IS NULL AND notification_level='muted'
      FROM message_thread_members WHERE ${who}`),'t');
    assert.equal(asUser(guest,`SELECT count(*) FROM messages WHERE id='${message}'`).at(-1),'0');
    for (const role of ['anon','authenticated']) {
      assert.equal(scalar(`SELECT has_column_privilege('${role}','public.message_thread_members','trip_access_ended_at','SELECT')`),'f');
      assert.equal(scalar(`SELECT has_column_privilege('${role}','public.message_thread_members','trip_return_from_at','SELECT')`),'f');
    }
  });
  const review = () => ({...invitation,revision:"a".repeat(64)});
  it("withholds response keys, guest bindings and the lookup from API users", () => {
    for (const role of ["anon","authenticated","service_role"]) {
      const allowed=role==="service_role"?"t":"f";
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.trip_invitation_response_once(jsonb,boolean)','EXECUTE')`),allowed);
      for (const op of ["SELECT","INSERT","UPDATE","DELETE"]) {
        assert.equal(scalar(`SELECT has_table_privilege('${role}','public.trip_invitation_response_scope','${op}')`),
          ["SELECT","INSERT"].includes(op)?allowed:"f");
      }
    }
    assert.equal(scalar("SELECT relrowsecurity FROM pg_class WHERE oid='public.trip_invitation_response_scope'::regclass"),"t");
  });
  for (const enabled of [false,true]) {
    const path=enabled?"kernel":"legacy";
    it(path+" serializes simultaneous accepts, replays across a flag change and refuses replay after removal",async () => {
      const cmd=issue("ACCEPT_INVITE",guest,{invitation:review()});
      const before=facts();
      await assertQueuedResponse(responseSql(cmd,enabled),responseSql(cmd,enabled),true);
      assert.equal(membership(),"member/accepted");
      assert.equal(scalar(`SELECT count(*) FROM public.trip_invitation_response_scope WHERE trip_id='${trip}'`),"1");
      if (!enabled) assert.equal(facts(),before);
      const after=facts();
      const replay=respond(responseSql(cmd,!enabled));
      assert.equal(replay.duplicate,true);
      assert.equal(replay.version!==null,enabled);
      assert.equal(facts(),after);
      assert.equal(kernel(issue("REMOVE_PARTICIPANT",host,{user_id:guest})).ok,true);
      assert.equal(respond(responseSql(cmd,null)).ok,false);
      assert.equal(membership(),null);
    });
    it(path+" distinguishes a scoped cancellation from a different command and a different organizer",() => {
      const cmd=issue("REMOVE_PARTICIPANT",host,{user_id:guest,invitation:review()});
      const unrelated=issue("UPDATE_TRIP",host,{title:"Updated"});
      assert.equal(kernel(unrelated).ok,true);
      assert.equal(respond(responseSql({...cmd,idempotency_key:unrelated.idempotency_key},enabled)).ok,false);
      assert.equal(membership(),"invited/accepted");
      assert.equal(respond(responseSql(cmd,enabled)).ok,true);
      refused({...unrelated,idempotency_key:cmd.idempotency_key});
      refused({...cmd,payload:{user_id:guest}});
      assert.equal(respond(responseSql(cmd,null)).duplicate,true);
      const successor=seedUser("ti_after");
      try {
        exec(`UPDATE public.trips SET owner_id='${successor}' WHERE id='${trip}'`);
        assert.equal(respond(responseSql(cmd,null)).ok,false);
        assert.equal(respond(responseSql({...cmd,actor_user_id:successor},null)).ok,false);
      } finally { deleteUser(successor); }
    });
    it(path+" cannot commit a decline if storing its reply fails", () => {
      const cmd=issue("DECLINE_INVITE",guest,{invitation:review()});
      const before=facts();
      const constraint="fail_reply_"+randomUUID().replaceAll("-","");
      exec(`ALTER TABLE public.trip_invitation_response_scope ADD CONSTRAINT ${constraint} CHECK(trip_id<>'${trip}') NOT VALID`);
      try {
        assert.throws(()=>respond(responseSql(cmd,enabled)),new RegExp(constraint));
        assert.equal(facts(),before);
        assert.equal(membership(),"invited/accepted");
        assert.equal(cooldown(),null);
        assert.equal(respond(responseSql(cmd,null)).reason,"missing");
      } finally {
        exec(`ALTER TABLE public.trip_invitation_response_scope DROP CONSTRAINT ${constraint}`);
      }
      assert.equal(respond(responseSql(cmd,enabled)).ok,true);
      const first=cooldown();
      assert.ok(first);
      assert.equal(respond(responseSql(cmd,null)).duplicate,true);
      assert.equal(cooldown(),first);
    });
  }
  for (const path of ["kernel","legacy"]) {
    it(path+" cancellation queued behind acceptance cannot remove accepted crew", async () => {
      await assertQueuedResponse(`SELECT public.trip_kernel_execute(${jsonLiteral(accept())})`,
        path==="kernel" ? `SELECT public.trip_kernel_execute(${jsonLiteral(cancel())})` : legacy("cancel"));
      assert.equal(membership(),"member/accepted");
      assert.equal(scalar(`SELECT count(*) FROM public.trip_events WHERE trip_id='${trip}' AND type='trip.participant_removed'`),"0");
    });
    it(path+" acceptance rechecks a block committed while waiting for the trip lock",async () => {
      const before=facts();
      await assertQueuedResponse(`UPDATE public.trips SET title='Changed' WHERE id='${trip}';
        INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${host}','${guest}');
        SELECT json_build_object('ok',true)`,
        path==="kernel" ? `SELECT public.trip_kernel_execute(${jsonLiteral(accept())})` : legacy("accept"));
      assert.equal(membership(),"invited/accepted");
      assert.equal(facts(),before);
    });
  }
  for (const action of ["accept","cancel","decline"]) {
    it("refuses legacy "+action+" after an organizer transfer while waiting",async () => {
      const successor=seedUser("ti_next");
      try {
        const before=facts();
        await assertQueuedResponse(`UPDATE public.trips SET owner_id='${successor}' WHERE id='${trip}';
          SELECT json_build_object('ok',true)`,legacy(action));
        assert.equal(scalar(`SELECT owner_id FROM public.trips WHERE id='${trip}'`),successor);
        assert.equal(facts(),before);
        assert.equal(membership(),"invited/accepted");
        assert.equal(scalar(`SELECT count(*) FROM public.user_interaction_cooldowns WHERE target_user_id='${guest}'`),"0");
      } finally { deleteUser(successor); }
    });
  }
  it("restricts the legacy transaction to service callers and exact reviewed parties", () => {
    const signature="public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)";
    for (const role of ["anon","authenticated","service_role"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','${signature}','EXECUTE')`),role==="service_role"?"t":"f");
    }
    assert.equal(scalar(`SELECT prosecdef FROM pg_proc WHERE oid='${signature}'::regprocedure`),"f");
    for (const action of ["accept","decline","cancel"]) {
      assert.equal(respond(legacy(action,action==="cancel"?guest:host)).ok,false);
      for (const review of [{host},{...invitation,host:randomUUID()},{...invitation,status:null},
        {...invitation,created_at:"2000-01-01"}]) {
        assert.equal(respond(legacy(action,undefined,review)).ok,false);
      }
    }
    assert.equal(membership(),"invited/accepted");
    assert.equal(cooldown(),null);
  });
  it("legacy decline commits a single wait, preserves a longer one and never writes a kernel event", () => {
    const before=facts();
    exec(`INSERT INTO public.user_interaction_cooldowns(user_id,target_user_id,cooldown_type,expires_at)
      VALUES('${host}','${guest}','trip_invite',now()+interval '72 hours')`);
    const original=cooldown();
    assert.ok(original);
    assert.equal(respond(legacy("decline")).ok,true);
    assert.equal(membership(),null);
    assert.equal(respond(legacy("decline")).ok,false);
    assert.equal(cooldown(),original);
    assert.equal(facts(),before);
  });
  it("legacy cancellation does not create a cooldown and an old review cannot affect the next invitation", () => {
    const before=facts();
    assert.equal(respond(legacy("cancel")).ok,true);
    assert.equal(membership(),null);
    assert.equal(cooldown(),null);
    assert.equal(facts(),before);
    assert.equal(kernel(issue("INVITE_PARTICIPANT",host,{user_id:guest})).ok,true);
    assert.notEqual(generation().created_at,invitation.created_at);
    for (const action of ["accept","decline","cancel"]) assert.equal(respond(legacy(action)).ok,false);
    assert.equal(membership(),"invited/accepted");
    assert.equal(cooldown(),null);
  });
  it("allows cancellation of exactly the reviewed invitation", () => {
    const cmd=cancel();
    const first=kernel(cmd);
    assert.equal(first.ok,true);
    assert.equal(membership(),null);
    assert.equal(kernel(cmd).event_id,first.event_id);
    assert.equal(kernel(issue("INVITE_PARTICIPANT",host,{user_id:guest})).ok,true);
    assert.notEqual(generation().created_at,invitation.created_at);
    refused(cancel());
    refused(accept());
    refused(issue("DECLINE_INVITE",guest,{invitation}));
    assert.equal(membership(),"invited/accepted");
  });
  it("preserves withdrawn invitations", () => {
    exec(`UPDATE public.trip_members SET status='removed' WHERE user_id='${guest}'`);
    invitation=generation();
    refused(accept());
    refused(issue("DECLINE_INVITE",guest,{invitation}));
    refused(cancel());
    assert.equal(membership(),"invited/removed");
  });
  it("declines once with a 48 hour wait and restores both on rollback", () => {
    const cmd=issue("DECLINE_INVITE",guest,{invitation});
    const expiry=`SELECT expires_at FROM public.user_interaction_cooldowns WHERE user_id='${host}' AND target_user_id='${guest}' AND cooldown_type='trip_invite'`;
    const before=facts();
    const beforeTime=scalar("SELECT clock_timestamp()");
    const rolled=exec(`BEGIN; SET LOCAL ROLE service_role; SELECT public.trip_kernel_execute(${jsonLiteral(cmd)}); ${expiry}; ROLLBACK;`);
    assert.equal(rolled.length,2);
    assert.equal(facts(),before);
    assert.equal(scalar(expiry),null);
    assert.equal(membership(),"invited/accepted");
    assert.equal(kernel(cmd).ok,true);
    const first=scalar(expiry);
    assert.ok(first && beforeTime && Date.parse(first)>=Date.parse(beforeTime)+48*3600000);
    assert.equal(kernel(cmd).duplicate,true);
    assert.equal(scalar(expiry),first);
    refused(issue("INVITE_PARTICIPANT",host,{user_id:guest}));
    exec(`UPDATE public.user_interaction_cooldowns SET expires_at=now() WHERE user_id='${host}'`);
    assert.equal(kernel(issue("INVITE_PARTICIPANT",host,{user_id:guest})).ok,true);
  });
  for (const why of ["changed host","block","expiry","private restriction","hosting"]) it("rechecks "+why+" before joining", () => {
    if (why==="changed host") invitation={...invitation,host:randomUUID()};
    if (why==="block") exec(`INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${guest}','${host}')`);
    if (why==="expiry") exec(`UPDATE public.trips SET start_date='2000-01-01',end_date='2000-01-02' WHERE id='${trip}'`);
    if (why==="private restriction" || why==="hosting") exec(`INSERT INTO public.trust_restrictions(user_id,restriction_type,reason)
      VALUES ('${why==="hosting"?host:guest}','${why==="hosting"?"hosting":"private_plan_access"}','fixture')`);
    refused(accept());
    assert.equal(respond(legacy("accept")).ok,false);
    assert.equal(membership(),"invited/accepted");
  });
});

// 4399 closed these to clients; the row policies and older files proved above are still there.
import { clientRightsAsBefore4399 } from "./clientRights.js";
clientRightsAsBefore4399("messages", "trip_members");

// Exercise the actual scripts in reverse dependency order. This clone has
// no other writers. A regular invitation may wait, a return may not.
it("4325–4329 and 4427 retain an ordinary invitation, a consumed return key and the original response across reapply", {skip: !HAVE_DB}, async () => {
  const w = await bookingOwnerWorld("invite_reapply");
  try {
    const host = seedUser("history_host"), guest = seedUser("history_guest"), waiting = seedUser("history_wait");
    const trip = randomUUID(), used = randomUUID();
    const issue = (type: string, actor: string, payload: object) => command({trip_id:trip, actor_user_id:actor, type, payload});
    const member = (id: string) => JSON.parse(scalar(`SELECT json_build_object('host','${host}','status',status,'created_at',created_at)
      FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${id}'`)!);
    const depart = () => JSON.parse(scalar(`UPDATE public.trip_members SET role='member',status='left',permissions_version=7
      WHERE trip_id='${trip}' AND user_id='${guest}' RETURNING json_build_object('role',role,'created_at',created_at,'permissions_version',permissions_version)`)!);
    const open = (key: string, prior: object) => scalar(`SET ROLE service_role; SELECT public.trip_open_return_invite(
      '${trip}','${host}','${guest}','${key}',${jsonLiteral(prior)})`);
    assert.equal(kernel(issue("CREATE_TRIP",host,{title:"History",destination_city:"Porto",visibility:"private"})).ok,true);
    for (const user_id of [guest,waiting]) assert.equal(kernel(issue("INVITE_PARTICIPANT",host,{user_id})).ok,true);
    const pending = member(waiting);
    assert.equal(kernel(issue("ACCEPT_INVITE",guest,{invitation:member(guest)})).ok,true);
    assert.equal(open(used,depart()),"t");
    const cmd = issue("ACCEPT_INVITE",guest,{invitation:{...member(guest),reviewed:true,revision:"a".repeat(64)}});
    const reply = () => JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_invitation_response_once(${jsonLiteral(cmd)},true)`)!);
    const first = reply();
    assert.equal(first.ok,true);
    assert.ok(first.event_id);
    const saved = () => w.root.one(`SELECT jsonb_build_object(
      'history',(SELECT jsonb_agg(r) FROM public.trip_return_invitations r WHERE trip_id=$1),
      'scope',(SELECT jsonb_agg(s) FROM public.trip_invitation_response_scope s WHERE trip_id=$1),
      'receipts',(SELECT jsonb_agg(c ORDER BY c.idempotency_key) FROM public.trip_command_receipts c WHERE trip_id=$1),
      'members',(SELECT jsonb_agg(m ORDER BY m.user_id) FROM public.trip_members m WHERE trip_id=$1))`, [trip]);
    const before = await saved();
    assert.equal(before.history.length,1);
    assert.equal(before.scope.length,1);
    const unchanged = async () => {
      assert.deepEqual(await saved(),before);
      for (const table of ["trip_return_invitations","trip_invitation_response_scope"]) {
        assert.equal(await w.root.one(`SELECT relrowsecurity AND NOT has_table_privilege('anon',oid,'SELECT')
          AND NOT has_table_privilege('authenticated',oid,'SELECT') AND has_table_privilege('service_role',oid,'SELECT')
          FROM pg_class WHERE oid=to_regclass($1)`, ["public."+table]),true);
      }
    };
    // 4441, 4442, 4443 and 4440 come off first. 4440 changes functions only and does not have to wait for somebody who writes a membership.
    await w.script(noticesOff());
    for (const n of [4442,4443]) await w.script(rollback(n));
    await w.root.all("DELETE FROM public.message_threads WHERE thread_type='trip' AND trip_id<>$1", [trip]); // returned travelers of other suites, who wait for a chat
    await w.script(rollback(4440));
    await unchanged();
    for (const n of [4427,4329,4328,4327,4326,4325]) {
      const active = await w.hold("UPDATE public.trip_members SET status=status WHERE trip_id=$1 AND user_id=$2", [trip, waiting]);
      try {
        await assert.rejects(w.script(rollback(n)), { code: "55P03" });
        await w.script("ROLLBACK");
      } finally { await active.release(); }
      await unchanged();
      await w.script(rollback(n));
      await unchanged();
    }
    assert.equal(await w.root.one("SELECT to_regprocedure('public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb)') IS NULL"),true);
    for (const n of [4325,4326,4327,4328,4329,4427,4440,4441,4442,4443]) { await w.script(migration(n)); await unchanged(); }
    const replay = reply();
    assert.deepEqual([replay.ok,replay.duplicate,replay.event_id,replay.version],[true,true,first.event_id,first.version]);
    await unchanged();
    const accepted = JSON.parse(scalar(`SET ROLE service_role; SELECT public.trip_legacy_invitation_response(
      '${trip}','${waiting}','${waiting}','accept',${jsonLiteral(pending)})`)!);
    assert.equal(accepted.ok,true);
    const again = depart();
    assert.equal(open(used,again),"f");
    assert.equal(open(randomUUID(),again),"t");
  } finally { await w.close(); }
});
