import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { HAVE_DB, command, currentDatabaseUrl, deleteUser, exec, jsonLiteral, kernel, scalar, seedUser } from "./localDb.ts";

describe("Reviewed trip invitations under the kernel lock", {skip: !HAVE_DB && "LOCAL_DB_URL required"}, () => {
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
  it("a cancellation queued behind acceptance cannot remove accepted crew", async () => {
    const child=spawn("psql",["-X","-qAt","-v","ON_ERROR_STOP=1",currentDatabaseUrl()],{stdio:"pipe"});
    const exit=once(child,"exit");
    let errors="";
    child.stderr.on("data",b=>{errors+=b;});
    try {
      const ready=once(child.stdout,"data",{signal:AbortSignal.timeout(10000)});
      child.stdin.write(`BEGIN; SET LOCAL ROLE service_role; SELECT public.trip_kernel_execute(${jsonLiteral(accept())});\n`);
      const result=JSON.parse(String((await ready)[0]));
      assert.equal(result.ok,true);
      const waiting=spawn("psql",["-X","-qAt","-v","ON_ERROR_STOP=1",currentDatabaseUrl()],{stdio:"pipe"});
      const finished=once(waiting,"exit");
      let output="";
      waiting.stdout.on("data",b=>{output+=b;});
      waiting.stderr.on("data",b=>{errors+=b;});
      const tag="cancel_"+randomUUID();
      waiting.stdin.end(`SET application_name='${tag}'; SET statement_timeout='12s'; SET ROLE service_role;
        SELECT public.trip_kernel_execute(${jsonLiteral(cancel())});\n`);
      const deadline=Date.now()+8000;
      while (scalar(`SELECT count(*) FROM pg_stat_activity WHERE application_name='${tag}' AND wait_event_type='Lock'`)!=="1") {
        if (Date.now()>=deadline || waiting.exitCode!==null) assert.fail("no lock wait observed "+errors);
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      child.stdin.end("COMMIT;\n");
      assert.equal((await exit)[0],0,errors);
      assert.equal((await finished)[0],0,errors);
      assert.equal(JSON.parse(output).ok,false);
      assert.equal(membership(),"member/accepted");
      assert.equal(scalar(`SELECT count(*) FROM public.trip_events WHERE trip_id='${trip}' AND type='trip.participant_removed'`),"0");
    } finally {
      if (!child.stdin.writableEnded) child.stdin.end("ROLLBACK;\n");
      await exit;
    }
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
    assert.equal(membership(),"invited/accepted");
  });
});
