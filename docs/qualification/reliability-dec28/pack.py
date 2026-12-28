"""Prepare an offline, pinned, rollback-only schema rehearsal. Never connects to a database."""

from pathlib import Path
import hashlib
import json
import re
import secrets
import sys

PIN = "e3ccea3f137a0e13781d32589916fbd233f1433da6fcc6a68c7e6cfb8435d4bc"
EMPTY = """BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='80s';
DO $guard$
BEGIN
 IF NOT pg_try_advisory_xact_lock(4997284399) OR EXISTS(SELECT FROM auth.users)
 OR EXISTS(SELECT FROM storage.objects) OR EXISTS(SELECT FROM storage.buckets)
 OR EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
 OR EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
 OR EXISTS(SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)
 OR to_regnamespace('beta_bootstrap') IS NOT NULL
 OR EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database() AND state IS NOT NULL
           AND state NOT IN ('idle','disabled') AND pid<>pg_backend_pid())
 THEN RAISE EXCEPTION 'requires an empty, isolated project'; END IF;
END $guard$;
"""


def check(test, msg):
    if not test:
        raise ValueError(msg)


def sha(data):
    return hashlib.sha256(data.encode()).hexdigest()


def build(raw, token):
    check(sha(raw) == PIN, "unreviewed chain or apply order")
    check(re.fullmatch("[0-9a-f]{16}", token), "invalid scratch identifier")
    ns = "rq_" + token
    saved = "rq_saved_" + token
    # Later statements need these enum labels before a transaction could commit.
    for typ, item in [
        ("tag_permission_level", "approval_required"),
        ("collection_entity_type", "gem"),
        ("underexposure_status_enum", "normal"),
    ]:
        at = raw.index(")$bb$", raw.index("CREATE TYPE public." + typ + " AS ENUM"))
        raw = raw[:at].rstrip() + ", '" + item + "'\n" + raw[at:]
    stage, tables, types = [], set(), set()

    def partition(match):
        statement = match[1]
        words = statement.split()
        if statement.startswith("CREATE TYPE public."):
            types.add(words[2])
        elif statement.startswith("CREATE TABLE public."):
            if re.search(r"geography|public\.\w+\(|extensions\.|auth\.|storage\.|\w+\.\w+\.", statement):
                return match[0]
            tables.add(words[2])
        elif statement.startswith("ALTER TABLE ONLY public."):
            internal_fk = (
                " FOREIGN KEY " in statement
                and "REFERENCES public." in statement
                and set(re.findall(r"public\.\w+", statement)) <= tables
            )
            if words[3] not in tables or not (
                internal_fk or re.search(r" (PRIMARY KEY|UNIQUE) ", statement)
            ):
                return match[0]
        elif statement.startswith("ALTER TABLE public.") and statement.endswith(
            " ENABLE ROW LEVEL SECURITY"
        ):
            if words[2] not in tables:
                return match[0]
        elif statement.startswith(("CREATE INDEX ", "CREATE UNIQUE INDEX ")):
            if statement.split(" ON ")[1].split()[0] not in tables or re.search(
                r"public\.\w+\(|gin_trgm_ops|geometry|geography|gist|\bUSING gin", statement
            ):
                return match[0]
        else:
            return match[0]
        # Only empty structures. No application rows, grants, policies, triggers or routines.
        stage.append(statement.replace("public.", ns + ".") + ";")
        return "$bb$SELECT 1$bb$"

    at = raw.index("-- reference rows")
    raw = re.sub(r"\$bb\$(.*?)\$bb\$", partition, raw[:at], flags=re.S) + raw[at:]
    check((len(tables), len(types), len(stage)) == (380, 69, 2392), "unexpected baseline")
    check(all(re.fullmatch(r"public\.[a-z0-9_]+", f) for f in tables | types), "unsafe identifier")
    # The API limits request size. Keep the savepoint in 2182 outside dynamic SQL.
    at = raw.index("-- 3350_")
    early, late = raw[:at], raw[at:]
    parts = re.split(r"(?m)(?=^-- [0-9]{4}_[a-z0-9_]+\.sql$)", late)[1:]
    check("".join(parts) == late and len(parts) == 537, "unexpected part boundaries")
    check(
        not re.search(r"(?im)^\s*(commit|abort|rollback|end transaction)\s*;", raw), "transaction escape"
    )
    check("$rq_part$" not in raw, "conflicting delimiter")
    fingerprint = sha(late)
    ddl = "\n".join(stage)
    files = {}
    owned = f"""
DO $owned$
BEGIN
 IF obj_description('{ns}'::regnamespace,'pg_namespace') IS DISTINCT FROM '{fingerprint}'
 OR (SELECT count(*) FROM pg_class WHERE relnamespace='{ns}'::regnamespace AND relkind='r')<>381
 OR EXISTS(SELECT FROM pg_class WHERE relnamespace='{ns}'::regnamespace AND relkind='r' AND NOT relrowsecurity)
 OR EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_schema_privilege(r,'{ns}','usage'))
 THEN RAISE EXCEPTION 'scratch ownership, count, RLS or isolation changed'; END IF;
END $owned$;
"""
    files["00-prepare.sql"] = (
        EMPTY
        + f"""
DO $fresh$
BEGIN
 IF EXISTS(SELECT FROM pg_namespace WHERE nspname ~ '^(rq_|rqi_|qualification_)')
 OR EXISTS(SELECT FROM pg_constraint WHERE conname IN
   ('compass_conversation_messages_role_check','compass_conversations_status_check'))
 THEN RAISE EXCEPTION 'scratch or unscoped 2996 constraint collision'; END IF;
END $fresh$;
CREATE SCHEMA {ns};
REVOKE ALL ON SCHEMA {ns} FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON SCHEMA {ns} IS '{fingerprint}';
{ddl}
CREATE TABLE {ns}.rq_parts(seq integer PRIMARY KEY,src text NOT NULL);
ALTER TABLE {ns}.rq_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA {ns} FROM PUBLIC,anon,authenticated,service_role;
{owned}
COMMIT;
SELECT 'prepared' AS result;
"""
    )
    rows, size = [], 0
    for index, part in enumerate(parts):
        rows.append(f"({index},$rq_part$" + part + "$rq_part$)")
        size += len(part.encode())
        if size >= 1200000 or index + 1 == len(parts):
            files[f"{len(files):02}-parts.sql"] = (
                EMPTY
                + owned
                + f"INSERT INTO {ns}.rq_parts VALUES "
                + ",\n".join(rows)
                + f";\nCOMMIT;\nSELECT count(*) AS loaded FROM {ns}.rq_parts;\n"
            )
            rows, size = [], 0
    files["80-replay.sql"] = (
        EMPTY
        + owned
        + f"""
LOCK TABLE {ns}.rq_parts IN ACCESS EXCLUSIVE MODE;
DO $integrity$
BEGIN
 IF (SELECT encode(sha256(convert_to(string_agg(src,'' ORDER BY seq),'UTF8')),'hex') FROM {ns}.rq_parts)
    IS DISTINCT FROM '{fingerprint}' THEN RAISE EXCEPTION 'incomplete or changed parts'; END IF;
END $integrity$;
-- Both renames are transaction-local. No existing object is dropped or committed.
ALTER SCHEMA public RENAME TO {saved};
ALTER SCHEMA {ns} RENAME TO public;
ALTER TABLE public.rq_parts SET SCHEMA {saved};
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
{early}
DO $replay$
DECLARE part record;
BEGIN
 FOR part IN SELECT * FROM {saved}.rq_parts ORDER BY seq LOOP
   EXECUTE part.src;
 END LOOP;
END $replay$;
DO $final$
DECLARE t text; r text;
BEGIN
 IF to_regclass('public.trail_mixed_recoveries') IS NULL OR to_regclass('public.media_visual_embeddings') IS NULL
 THEN RAISE EXCEPTION 'missing prerequisite'; END IF;
 FOREACH t IN ARRAY ARRAY['passport_memories','passport_postcards','passport_stamps','portava_featured'] LOOP
   FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
     IF has_any_column_privilege(r,'public.'||t,'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_table_privilege(r,'public.'||t,'DELETE,TRUNCATE,TRIGGER')
     THEN RAISE EXCEPTION 'unexpected direct grant for % on %', r,t; END IF;
   END LOOP;
 END LOOP;
END $final$;
ROLLBACK;
SELECT 'rolled back after 4399' AS result,
 (SELECT count(*) FROM pg_tables WHERE schemaname='public') AS remaining,
 to_regnamespace('{saved}') IS NULL AS original_restored;
"""
    )

    def qualified(names):
        return ",".join(n.replace("public.", ns + ".") for n in sorted(names))

    files["90-clean.sql"] = (
        EMPTY
        + owned
        + f"""
-- Drop only the exact scratch set. Unknown objects, content or dependencies stop cleanup.
DO $empty$
DECLARE t record; occupied boolean;
BEGIN
 FOR t IN SELECT relname FROM pg_class WHERE relnamespace='{ns}'::regnamespace AND relkind='r' AND relname<>'rq_parts' LOOP
   EXECUTE format('SELECT EXISTS (SELECT FROM {ns}.%I)',t.relname) INTO occupied;
   IF occupied THEN RAISE EXCEPTION 'data found in scratch'; END IF;
 END LOOP;
END $empty$;
DROP TABLE {ns}.rq_parts,{qualified(tables)} RESTRICT;
DROP TYPE {qualified(types)} RESTRICT;
DROP SCHEMA {ns} RESTRICT;
COMMIT;
SELECT to_regnamespace('{ns}') IS NULL AS removed;
"""
    )
    return files


if __name__ == "__main__":
    out = Path(sys.argv[1])
    files = build(sys.stdin.read(), secrets.token_hex(8))
    out.mkdir(mode=0o700)
    for name, text in files.items():
        (out / name).write_text(text)
    (out / "digests.json").write_text(json.dumps({k: sha(v) for k, v in files.items()}, indent=2))
