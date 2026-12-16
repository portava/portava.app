import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { HAVE_DB, asUser, command, currentDatabaseUrl, deleteUser, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";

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
  afterEach(() => { deleteUser(host); deleteUser(guest); });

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
  async function assertQueuedResponse(holder:string, waiter:string, replay=false) {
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
      const finished=once(waiting,"exit");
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
      assert.equal(second.ok,replay);
      if (replay) {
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
