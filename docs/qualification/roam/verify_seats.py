"""Exercise the mounted Roam API in a fresh clone on a local PostgreSQL socket."""
import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

parser = argparse.ArgumentParser()
parser.add_argument("--template", required=True, help="Local empty schema before 4233 or an explicitly migrated template")
parser.add_argument("--migrated-template", action="store_true",
                    help="Clone an empty, integrated candidate and exercise its installed owners without replaying the Roam subset")
parser.add_argument("--postgrest", required=True, type=Path)
source = parser.add_mutually_exclusive_group(required=True)
source.add_argument("--reference", type=Path, help="Frozen Roam directory containing live.py")
source.add_argument("--without-reference", action="store_true",
                    help="Leave out, by name, what needs that directory, and use a made-up city model")
parser.add_argument("--output", required=True, type=Path, help="Directory for the concrete non-secret replay trace")
parser.add_argument("--rehearse-rollout", action="store_true", help="Exercise populated migrations, concurrent discovery opens and flag rollback")
parser.add_argument("--replacements-only", action="store_true", help="Run just the mounted Trips replacement case in a clean clone")
parser.add_argument("--upgrade-replacements", action="store_true",
                    help="Prepare pending work on 4323 and apply 4330–4334, 4343, 4346, 4353–4354, 4363 and 4368–4369 only inside the disposable copy")
args = parser.parse_args()
if args.upgrade_replacements and not (args.replacements_only and args.migrated_template):
    parser.error("The pending upgrade requires --replacements-only and an integrated --migrated-template")
if args.replacements_only and args.rehearse_rollout:
    parser.error("Choose either the replacement scenario or the rollout scenario")
if args.migrated_template and args.rehearse_rollout:
    parser.error("Rollout requires the pre-Roam template")
if args.without_reference and args.rehearse_rollout:
    parser.error("The rollout scenario needs --reference")
args.output.mkdir(parents=True, exist_ok=True)
trace = (args.output/"native-seat-trace.json").resolve()
if not os.getenv("PGHOST", "").startswith("/"):
    raise SystemExit("Set PGHOST to a disposable local PostgreSQL Unix socket directory.")
root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
db = "roam_seats_" + uuid.uuid4().hex[:12]
login = db + "_login"

def query(sql, name=db):
    return subprocess.run(["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", name],
                          input=sql, text=True, check=True, stdout=subprocess.PIPE).stdout.strip()

counted = {"scenario": 0, "notRun": 0}
def run_part(command, **options):
    """Run one part of the harness. Without the reference its printed scenarios and left-out comparisons are counted."""
    if not args.without_reference:
        return subprocess.run(command, check=True, **options)
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True, **options) as part:
        for line in part.stdout:
            print(line, end="", flush=True)
            for kind in counted:
                counted[kind] += line.startswith('{"%s":' % kind)
    if part.returncode:
        raise subprocess.CalledProcessError(part.returncode, command)

secret = secrets.token_urlsafe(48)
def token(fields):
    def encode(value):
        return base64.urlsafe_b64encode(value).rstrip(b"=")
    payload = encode(b'{"alg":"HS256","typ":"JWT"}') + b"." + encode(json.dumps(fields).encode())
    return (payload + b"." + encode(hmac.new(secret.encode(), payload, hashlib.sha256).digest())).decode()

users = {name: str(uuid.uuid4()) for name in ("host", "cohost", "manager", "a", "b", "outsider","recover","first","prior","booker","attendee","incoming")}
moment, place = str(uuid.uuid4()), str(uuid.uuid4())
subprocess.run(["createdb", "-T", args.template, db], check=True)
try:
    print("Local fixture", db, query("select version()"), flush=True)
    migrations = sorted((api/"src/migrations").glob("4*_roam_*.sql"))
    if args.migrated_template:
        if query("""SELECT NOT EXISTS(SELECT FROM auth.users)
            AND NOT EXISTS(SELECT FROM public.roam_core_jobs)
            AND position('trail_mixed_recoveries' in pg_get_functiondef('public.roam_core_claim(uuid,uuid)'::regprocedure))>0
            AND position('pg_advisory_xact_lock' in pg_get_functiondef('public.roam_core_finish(uuid,uuid,text,jsonb)'::regprocedure))>0
            AND to_regprocedure('public.publish_trip_access_session(text,uuid,uuid,uuid,jsonb)') IS NOT NULL""") != "t":
            raise RuntimeError("Expected an empty local candidate including mixed job claims, abandonment fences and trip access")
        print("Using installed combined owners", args.template, flush=True)
        migrations = []
    if migrations:
        # The isolated pre-Roam template predates Trips reservation links.
        # Install the unchanged private predicate from that migration only.
        source = (api/"src/migrations/4304_trip_reservation_links.sql").read_text()
        start = source.index("CREATE FUNCTION public.trip_reservation_participant(")
        if query("SELECT to_regprocedure('public.trip_reservation_participant(uuid,uuid)') IS NULL") == "t":
            query(source[start:source.index("$$;", start)+3] +
                  "REVOKE ALL ON FUNCTION public.trip_reservation_participant(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;")
            print("Isolated template with Trips predicate from 4304", flush=True)
    rollout = [p for p in migrations if int(p.name[:4]) >= 4252] if args.rehearse_rollout else []
    for migration in migrations:
        if migration not in rollout:
            query(migration.read_text())
    query("CREATE ROLE " + login + " LOGIN NOINHERIT; GRANT service_role, anon TO " + login)
    query("INSERT INTO auth.users(id,email) VALUES " +
          ",".join(f"('{u}','{u}@example.invalid')" for u in users.values()))
    query("INSERT INTO profiles(id,handle,name) VALUES " +
          ",".join(f"('{u}','r_{u[:8]}','Fixture {r}')" for r,u in users.items()) +
          " ON CONFLICT(id) DO NOTHING")
    query(f"INSERT INTO places(id,name,normalized_name) VALUES ('{place}','Fixture','fixture'); "
          f"INSERT INTO shared_moments(id,owner_id,place_id,title) VALUES ('{moment}','{users['host']}','{place}','Fixture');")
    query("INSERT INTO shared_moment_memberships(moment_id,user_id,role,status) VALUES " +
          ",".join(f"('{moment}','{u}','{dict(host='owner',manager='manager').get(r,'member')}','accepted')"
                   for r,u in users.items() if r != "outsider"))
    if rollout:
        seed = Path(__file__).with_name("rollout_catalog.sql")
        subprocess.run(["psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-d", db,
                        *[arg for k,v in users.items() for arg in ("-v", f"{k}={v}")],
                        "-f", str(seed)], check=True)
        original = query("select count(*) from notifications")
        def fresh_profile_sample(label):
            # Run under fresh profile statistics separately from the warm HTTP test.
            # Roll back the statistics change so both HTTP runs use the seeded state.
            rows = f"select * from roam_activity_rows('{users['a']}',null,30,null)"
            report = query(f"""BEGIN; ANALYZE profiles;
                EXPLAIN (ANALYZE,BUFFERS,TIMING OFF) {rows};
                SELECT count(*),md5(string_agg(to_jsonb(x)::text,'|' ORDER BY x.id)) FROM ({rows}) x;
                ROLLBACK;""")
            (args.output / f"{label}-fresh-profile.log").write_text(report+"\n")
            return report.splitlines()[-1]

        # Select the profile optimization by purpose, so renumbering the
        # upgrade cannot silently remove the before/after comparison.
        profiles = [p for p in rollout if p.name.endswith("_roam_activity_profile_lookup.sql")]
        if len(profiles) != 1:
            raise RuntimeError("Expected exactly one Roam activity profile lookup migration")
        for migration in rollout:
            body = migration.read_text().strip()
            assert body.startswith("BEGIN;") and body.endswith("COMMIT;")
            old_result = fresh_profile_sample("old") if migration == profiles[0] else None
            query(body[:-len("COMMIT;")] + "ROLLBACK;")
            before = time.monotonic()
            query(body)
            elapsed_ms = (time.monotonic()-before)*1000
            if old_result is not None:
                assert fresh_profile_sample("new") == old_result
            print("Applied after transactional rollback", migration.name,
                  round(elapsed_ms, 2), "ms", flush=True)
        assert query("select count(*) from notifications") == original
        assert query("select bool_and(not enabled) and count(*)=2 from feature_flags where flag in ('roam_activity_enabled','roam_v2_for_you_enabled')") == "t"
    assert query("SELECT count(*) FROM feature_flags WHERE flag IN ('roam_public_live_plans_enabled','roam_assisted_offers_enabled') AND NOT enabled") == "2"
    query("INSERT INTO feature_flags(flag,enabled) VALUES " +
          ",".join(f"('{flag}',true)" for flag in ["roam_activity_enabled","roam_assisted_offers_enabled","roam_public_live_plans_enabled","shared_moments_enabled","external_places_enabled","live_places_enabled","place_days_enabled"]) +
          " ON CONFLICT(flag) DO UPDATE SET enabled=true")
    assert query("select bool_and(not has_table_privilege(r,t,'INSERT,UPDATE,DELETE,SELECT')) "
                 "from unnest(array['anon','authenticated','service_role']) r, "
                 "unnest(array['roam_occurrences','roam_parties','roam_admission_receipts','roam_reviewed_cards','roam_trip_links','roam_assistance_grants','roam_assistance_consent','roam_assisted_offers','roam_delivery_jobs','roam_entry_bulletins','roam_final_applications','roam_signal_publishers','roam_public_signals','roam_feed_facts','roam_watch_selections','roam_city_models','roam_first_displays','roam_trip_coordinators','roam_delegations','roam_coord_operations','roam_core_jobs','roam_outing_media','roam_bulletin_owners','roam_bulletin_versions','roam_inbox_receipts']) t") == 't'
    assert query("select not has_function_privilege('authenticated','roam_admission_command(uuid,uuid,uuid,jsonb)','EXECUTE')") == 't'
    assert query("select bool_and(not has_function_privilege(r,f,'EXECUTE')) from unnest(array['anon','authenticated']) r, "
                 "unnest(array['roam_trip_action(uuid,uuid,text,jsonb)','roam_delivery_step(text,uuid,uuid,text)','roam_recovery_action(uuid,text,jsonb)','roam_city_panel(uuid,text,integer,uuid)','roam_ranked_city_panel(uuid,text,integer,uuid,boolean)','roam_receive_bulletin(uuid,uuid,jsonb)','roam_receive_signals(uuid,uuid,jsonb)','roam_coordinate(uuid,uuid,text,jsonb)','roam_inbox_delivery(text,uuid,uuid)','roam_watch_selection(uuid,text,text,text)','roam_media_parents(uuid,uuid[],text,integer)','roam_group_upload(uuid,uuid,text,jsonb)','roam_host_invites(uuid,uuid,jsonb)','roam_watch_slate(uuid,jsonb,uuid,uuid[])','roam_media_search(uuid,text,text,jsonb)','roam_gem_place_key(hidden_gems)','roam_core_enqueue(uuid,uuid,jsonb)','roam_core_claim(uuid,uuid)','roam_core_finish(uuid,uuid,text,jsonb)','roam_core_finish_outcome(uuid,uuid,text,jsonb)']) f") == 't'
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with tempfile.TemporaryDirectory() as td:
        row_cap = "db-max-rows = 1000\n" if args.rehearse_rollout else ""
        config = Path(td) / "postgrest.conf"
        config.write_text(f'db-uri = "postgresql://{login}@/{db}?host={os.environ["PGHOST"]}&port={os.environ.get("PGPORT","5432")}"\n'
                          f'{row_cap}db-schemas = "public"\ndb-anon-role = "anon"\nserver-host = "127.0.0.1"\nserver-port = {port}\njwt-secret = "{secret}"\n')
        origin = f"http://127.0.0.1:{port}"
        service = token(dict(role="service_role", exp=int(time.time()) + 600))
        complete = False
        gateway = subprocess.Popen([str(args.postgrest),str(config)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    with urllib.request.urlopen(urllib.request.Request(origin+"/feature_flags?select=flag&limit=0",
                              headers={"Authorization":"Bearer "+service}), timeout=1):
                        break
                except OSError:
                    if gateway.poll() is not None: raise RuntimeError("Local gateway exited")
                    time.sleep(.1)
            else: raise RuntimeError("Gateway failed readiness check")
            fixture = dict(origin=origin, service=service, upgradeReplacements=args.upgrade_replacements, moment=moment, place=place, reference=None if args.without_reference else str(args.reference.resolve()), users=users,
                           tokens={r: secrets.token_urlsafe(32) for r in users})
            if args.without_reference and not args.replacements_only:
                script, model = str(Path(__file__).with_name("without_reference.py")), str(args.output.resolve()/"made-up-city-model.json")
                digest = subprocess.run([sys.executable, "-B", script, "model", model], check=True, text=True, stdout=subprocess.PIPE).stdout.strip()
                fixture["withoutReference"] = dict(script=script, model=model, digest=digest)
                print("Without the reserved reference. Every city score below comes from a made-up model", digest, flush=True)
            run_part(["node","--import","tsx/esm",str(Path(__file__).with_name("exercise_seats.mjs")),
                            *(["--replacements-only"] if args.replacements_only else [])],
                           env=os.environ | {"ROAM_FIXTURE":json.dumps(fixture),"ROAM_ROLLOUT":str(int(args.rehearse_rollout)),"PGDATABASE":db,"ROAM_TRACE":str(trace)},
                           cwd=api)
            if args.without_reference and not args.replacements_only:
                run_part([sys.executable, "-B", script, "traces", str(trace.parent)])
            elif not args.rehearse_rollout and not args.replacements_only:
                subprocess.run([sys.executable, str(Path(__file__).with_name("compare_discovery.py")), str(args.reference), str(trace.parent / "discovery-comparison.json")], check=True)
                subprocess.run([sys.executable, str(Path(__file__).with_name("replay_native_seats.py")), str(args.reference), str(trace)], check=True)
            complete = True
        finally:
            gateway.terminate()
            gateway.wait(timeout=10)
            if args.without_reference:
                print(f"{counted['scenario']} scenarios ran. {counted['notRun']} comparisons with the reserved reference did not run."
                      + ("" if complete else " The harness stopped before its end."), flush=True)
finally:
    subprocess.run(["dropdb",db], check=True)
    query("DROP ROLE IF EXISTS "+login, "postgres")
