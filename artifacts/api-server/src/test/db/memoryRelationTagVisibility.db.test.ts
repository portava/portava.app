import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { HAVE_DB, psql } from "./localDb.js";

test("a Memory owner's graph honors tag revocation while preserving independent relations", { skip: !HAVE_DB }, () => {
  const owner = randomUUID(), recipient = randomUUID(), neighbor = randomUUID(), memory = randomUUID();
  const role = (id: string) => `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${id}',true);`;
  const visible = `SELECT json_build_object('edges',coalesce(jsonb_agg(target_id || '/' || source_mode ORDER BY target_id,source_mode),'[]'))
    FROM public.memory_relations WHERE source_type='MEMORY' AND source_id='${memory}';`;
  const result = psql(`BEGIN;
    INSERT INTO auth.users(id) VALUES ('${owner}'),('${recipient}'),('${neighbor}');
    INSERT INTO public.profiles(id,handle,name) VALUES
      ('${owner}','o${owner.slice(0,8)}','Owner'),('${recipient}','r${recipient.slice(0,8)}','Recipient'),('${neighbor}','n${neighbor.slice(0,8)}','Neighbor');
    INSERT INTO public.memories(id,owner_id,visibility) VALUES ('${memory}','${owner}','only_me');
    INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES ('${memory}','${recipient}','approved'),('${memory}','${neighbor}','approved');
    INSERT INTO public.memory_relations(owner_id,source_type,source_id,target_type,target_id,relation_type,source_mode)
      VALUES ('${owner}','MEMORY','${memory}','PERSON','${recipient}','INSPIRED','USER_CREATED');
    CREATE TEMP TABLE relation_id AS SELECT id FROM public.memory_relations
      WHERE source_id='${memory}' AND target_id='${recipient}' AND source_mode='LEGACY_IMPORTED';
    GRANT SELECT ON relation_id TO authenticated;
    ${role(owner)} ${visible}
    SELECT json_build_object('ownerLookup',authz.memory_owner_can_read_tag_relation((SELECT id FROM relation_id)));
    ${role(neighbor)}
    SELECT json_build_object('outsideLookup',authz.memory_owner_can_read_tag_relation((SELECT id FROM relation_id)));
    RESET ROLE; UPDATE public.profiles SET tag_permission='nobody' WHERE id='${recipient}';
    ${role(owner)} ${visible}
    SELECT json_build_object('hidden',authz.memory_owner_can_read_tag_relation((SELECT id FROM relation_id)));
    ${role(neighbor)} ${visible}
    SELECT json_build_object('otherOwner',authz.memory_owner_can_read_tag_relation((SELECT id FROM relation_id)));
    RESET ROLE; UPDATE public.profiles SET tag_permission='anyone' WHERE id='${recipient}';
    ${role(owner)} ${visible}
    RESET ROLE; INSERT INTO public.profile_privacy_settings(user_id,allow_tagging) VALUES ('${recipient}',false);
    ${role(owner)} ${visible}
    RESET ROLE;
    SELECT json_build_object('kept', (SELECT status FROM public.memory_tags WHERE memory_id='${memory}' AND tagged_user_id='${recipient}'),
      'publicRpc', to_regprocedure('public.memory_owner_can_read_tag_relation(bigint)') IS NOT NULL,
      'anonymousAccess', has_function_privilege('anon','authz.memory_owner_can_read_tag_relation(bigint)','EXECUTE'));
    ROLLBACK;`);
  assert.equal(result.status, 0, result.stderr);
  const checks = result.stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  const independentlyAuthored = `${recipient}/USER_CREATED`;
  const allowed = [`${neighbor}/LEGACY_IMPORTED`, independentlyAuthored].sort();
  const all = [...allowed, `${recipient}/LEGACY_IMPORTED`].sort();
  assert.deepEqual(checks, [
    { edges: all }, { ownerLookup: true }, { outsideLookup: false }, { edges: allowed }, { hidden: false }, { edges: [] }, { otherOwner: false },
    { edges: all }, { edges: allowed }, { kept: "approved", publicRpc: false, anonymousAccess: false },
  ]);
});

test("4049 verifies existing approved sources, keeps orphan edges private, and repairs them only on real approval", { skip: !HAVE_DB }, () => {
  const owner = randomUUID(), approved = randomUUID(), pending = randomUUID(), orphan = randomUUID(), memory = randomUUID();
  const people = [owner, approved, pending, orphan];
  const mirror = (person: string) => `INSERT INTO public.memory_relations
    (owner_id,source_type,source_id,target_type,target_id,relation_type,source_mode,tag_source_approved)
    VALUES ('${owner}','MEMORY','${memory}','PERSON','${person}','RELATED','LEGACY_IMPORTED',true);`;
  const ownerRead = (label: string) => `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${owner}',true);
    SELECT json_build_object('${label}',coalesce(jsonb_agg(target_id ORDER BY target_id),'[]'))
      FROM public.memory_relations WHERE source_id='${memory}' AND source_mode='LEGACY_IMPORTED'; RESET ROLE;`;
  const upgrade = readFileSync(new URL("../../migrations/4049_memory_relation_tag_visibility.sql", import.meta.url), "utf8")
    .replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
  const result = psql(`BEGIN;
    INSERT INTO auth.users(id) VALUES ${people.map(id => `('${id}')`).join(",")};
    INSERT INTO public.profiles(id,handle,name) VALUES ${people.map(id => `('${id}','q${id.slice(0,8)}','Synthetic')`).join(",")};
    INSERT INTO public.memories(id,owner_id,visibility) VALUES ('${memory}','${owner}','only_me');
    INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES
      ('${memory}','${approved}','approved'),('${memory}','${pending}','pending');
    ${mirror(pending)} ${mirror(orphan)}
    ${ownerRead("claimedBoolean")}
    -- Previously stored graph rows acquire the new column with its false default.
    SET LOCAL session_replication_role=replica;
    UPDATE public.memory_relations SET tag_source_approved=false WHERE source_id='${memory}';
    SET LOCAL session_replication_role=origin;
    ${upgrade}
    ${ownerRead("upgraded")}
    UPDATE public.memory_tags SET status='approved' WHERE memory_id='${memory}' AND tagged_user_id='${pending}';
    ${ownerRead("repaired")}
    DELETE FROM public.memory_tags WHERE memory_id='${memory}' AND tagged_user_id='${pending}';
    ${mirror(pending)}
    ${ownerRead("afterRemoval")}
    SELECT json_build_object('clientWritable',has_column_privilege('authenticated','public.memory_relations','tag_source_approved','UPDATE'));
    ROLLBACK;`);
  assert.equal(result.status, 0, result.stderr);
  const answers = Object.assign({}, ...result.stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line)));
  assert.deepEqual(answers, {
    claimedBoolean: [approved], upgraded: [approved], repaired: [approved,pending].sort(),
    afterRemoval: [approved], clientWritable: false,
  });
});
