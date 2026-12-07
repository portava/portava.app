import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HAVE_DB, psql } from "./localDb.js";

test("mention notification upgrade and lifecycle keep each inbox bound to a live, consented tag", { skip: !HAVE_DB }, () => {
  const actor = randomUUID(), otherActor = randomUUID(), optedOut = randomUUID(), recipient = randomUUID(), outsider = randomUUID();
  const people = [actor, otherActor, optedOut, recipient, outsider];
  const past = randomUUID(), sharedSource = randomUUID();
  const cases = [
    { id: randomUUID(), source: sharedSource, type: "post", status: "pending", action: "suppress" },
    { id: randomUUID(), source: sharedSource, type: "comment", status: "approved", action: "delete" },
    { id: randomUUID(), source: randomUUID(), type: "message", status: "pending", action: "delete" },
    { id: randomUUID(), source: randomUUID(), type: "message", status: "approved", action: "suppress" },
  ];
  const ids = Object.fromEntries(["historical", "ordinary", "denied", "restored", "forged", "exactCopy", "stock", "neighbor"].map(k => [k, randomUUID()]));
  const tag = (who: string, type: string, source: string, state: string) =>
    `INSERT INTO public.tags(source_type,source_id,tagged_user_id,tagger_id,status) VALUES ('${type}','${source}','${who}','${actor}','${state}');`;
  const notice = (id: string, who: string, event: string, kind: string, source: string, sender = actor, body = "Synthetic update", title = "Update") =>
    `INSERT INTO public.notifications(id,user_id,actor_id,event_type,category,source_type,source_id,title,body)
     VALUES ('${id}','${who}','${sender}','${event}','${event.startsWith("telegraph") ? "telegraph" : "pulse"}','${kind}','${source}','${title}','${body}');`;
  const role = (id: string) => `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${id}',true);`;
  const probe = (name: string, expression: string) => `SELECT json_build_object('${name}',${expression});`;
  const exists = (id: string) => `EXISTS(SELECT FROM public.notifications WHERE id='${id}')`;
  const upgrade = readFileSync(new URL("../../migrations/4050_mention_notification_consent.sql", import.meta.url), "utf8")
    .replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
  // This transaction models records already on disk when the migration arrives.
  // Only fixture seeding bypasses triggers. Every assertion uses the installed rules.
  const result = psql(`BEGIN;
    INSERT INTO auth.users(id) VALUES ${people.map(id => `('${id}')`).join(",")};
    INSERT INTO public.profiles(id,handle,name) VALUES ${people.map(id => `('${id}','q${id.slice(0,8)}','Synthetic')`).join(",")};
    SET LOCAL session_replication_role=replica;
    ${tag(optedOut, "post", past, "approved")}
    UPDATE public.profiles SET tag_permission='nobody' WHERE id='${optedOut}';
    ${notice(ids.historical, optedOut, "pulse.user_tagged", "post", past, actor, "Old caption from the tag", "Tagged traveler")}
    ${notice(ids.ordinary, optedOut, "pulse.post_liked", "post", past)}
    ${notice(ids.exactCopy, optedOut, "digest.pulse", "digest", "day-1", actor, "Old caption from the tag")}
    ${notice(ids.stock, optedOut, "digest.pulse", "digest", "day-2", actor, "Someone mentioned you yesterday")}
    ${notice(ids.neighbor, optedOut, "digest.pulse", "digest", "day-3", actor, "Sunrise trip is ready")}
    ${cases.map(c => tag(recipient,c.type,c.source,c.status) + notice(c.id, recipient,
      c.type === "message" ? "telegraph.mention" : "pulse.user_tagged", c.type, c.source)).join("\n")}
    SET LOCAL session_replication_role=origin;
    ${upgrade}
    ${role(optedOut)}
    ${probe("old", exists(ids.historical))}
    ${probe("ownRecord", `EXISTS(SELECT FROM public.tags WHERE tagged_user_id='${optedOut}' AND source_id='${past}')`)}
    ${probe("ordinary", exists(ids.ordinary))}
    ${probe("digests", `(SELECT jsonb_object_agg(source_id,body) FROM public.notifications WHERE id IN ('${ids.exactCopy}','${ids.stock}','${ids.neighbor}'))`)}
    ${role(outsider)} ${probe("otherInbox", exists(ids.ordinary))} ${probe("otherTag", `EXISTS(SELECT FROM public.tags WHERE tagged_user_id='${optedOut}')`)}
    RESET ROLE; SET LOCAL ROLE service_role;
    ${notice(ids.denied, optedOut, "pulse.user_tagged", "post", past)}
    ${notice(ids.forged, recipient, "pulse.user_tagged", "post", sharedSource, otherActor)}
    ${probe("lateOrWrongActor", `(SELECT count(*) FROM public.notifications WHERE id IN ('${ids.denied}','${ids.forged}'))`)}
    UPDATE public.notifications SET dismissed_at=NULL WHERE id='${ids.historical}';
    ${probe("lateRevival", `(SELECT dismissed_at IS NULL FROM public.notifications WHERE id='${ids.historical}')`)}
    ${probe("oldDeliverable", `public.mention_notice_deliverable('${optedOut}','${ids.historical}')`)}
    ${probe("wrongRecipient", `public.mention_notice_deliverable('${outsider}','${cases[0]!.id}')`)}
    ${probe("backed", `public.mention_notice_deliverable('${recipient}','${cases[0]!.id}')`)}
    RESET ROLE; CREATE TEMP TABLE before_dismissal AS SELECT revision FROM public.tag_display_revision;
    ${cases.map((c,i) => {
      const row = `tagged_user_id='${recipient}' AND source_type='${c.type}' AND source_id='${c.source}'`;
      return `${c.action === "suppress" ? "UPDATE public.tags SET suppressed=true" : "DELETE FROM public.tags"} WHERE ${row};
        ${role(recipient)} ${probe("active" + i, `(SELECT coalesce(jsonb_agg(id ORDER BY id),'[]') FROM public.notifications WHERE id IN (${cases.map(x => `'${x.id}'`).join(",")}))`)}
        RESET ROLE;`;
    }).join("\n")}
    ${probe("revisionChanged", `(SELECT b.revision<>a.revision FROM before_dismissal b CROSS JOIN public.tag_display_revision a)`)}
    ${probe("suppressedRetained", `(SELECT count(*) FROM public.tags WHERE tagged_user_id='${recipient}' AND suppressed)`)}
    UPDATE public.profiles SET tag_permission='anyone' WHERE id='${optedOut}';
    ${notice(ids.restored, optedOut, "pulse.user_tagged", "post", past)}
    ${role(optedOut)} ${probe("sameOldNotice", exists(ids.historical))} ${probe("newlyPermitted", exists(ids.restored))}
    RESET ROLE; INSERT INTO public.profile_privacy_settings(user_id,allow_tagging) VALUES ('${optedOut}',false);
    ${role(optedOut)} ${probe("legacyToggle", exists(ids.restored))} ${probe("ordinaryAfterToggle", exists(ids.ordinary))}
    RESET ROLE;
    ${probe("clientGrant", "has_function_privilege('authenticated','public.mention_notice_deliverable(uuid,uuid)','EXECUTE')")}
    ROLLBACK;`);
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  assert.deepEqual(Object.assign({}, ...rows), {
    old: false, ownRecord: true, ordinary: true, otherInbox: false, otherTag: false,
    digests: { "day-1": "Open Activity Center to see current updates.", "day-2": "Open Activity Center to see current updates.", "day-3": "Sunrise trip is ready" },
    lateOrWrongActor: 0, lateRevival: false, oldDeliverable: false, wrongRecipient: false, backed: true,
    active0: cases.slice(1).map(x => x.id).sort(), active1: cases.slice(2).map(x => x.id).sort(), active2: [cases[3]!.id], active3: [], revisionChanged: true, suppressedRetained: 2,
    sameOldNotice: false, newlyPermitted: true, legacyToggle: false, ordinaryAfterToggle: true, clientGrant: false,
  });
});
