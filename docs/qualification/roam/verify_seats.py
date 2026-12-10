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
parser.add_argument("--template", required=True, help="Local schema immediately preceding 4056")
parser.add_argument("--postgrest", required=True, type=Path)
parser.add_argument("--reference", required=True, type=Path, help="Frozen Roam directory containing live.py")
parser.add_argument("--output", required=True, type=Path, help="Directory for the concrete non-secret replay trace")
args = parser.parse_args()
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

secret = secrets.token_urlsafe(48)
def token(fields):
    def encode(value):
        return base64.urlsafe_b64encode(value).rstrip(b"=")
    payload = encode(b'{"alg":"HS256","typ":"JWT"}') + b"." + encode(json.dumps(fields).encode())
    return (payload + b"." + encode(hmac.new(secret.encode(), payload, hashlib.sha256).digest())).decode()

users = {name: str(uuid.uuid4()) for name in ("host", "cohost", "manager", "a", "b", "outsider")}
moment, place = str(uuid.uuid4()), str(uuid.uuid4())
subprocess.run(["createdb", "-T", args.template, db], check=True)
try:
    print("Local fixture", db, query("select version()"), flush=True)
    query((api/"src/migrations/4056_roam_occurrence_admission.sql").read_text())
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
    query("INSERT INTO feature_flags(flag,enabled) VALUES " +
          ",".join(f"('{flag}',true)" for flag in ["shared_moments_enabled","external_places_enabled","live_places_enabled","place_days_enabled"]) +
          " ON CONFLICT(flag) DO UPDATE SET enabled=true")
    assert query("select bool_and(not has_table_privilege(r,t,'INSERT,UPDATE,DELETE,SELECT')) "
                 "from unnest(array['anon','authenticated','service_role']) r, "
                 "unnest(array['roam_occurrences','roam_parties','roam_admission_receipts']) t") == 't'
    assert query("select not has_function_privilege('authenticated','roam_admission_command(uuid,uuid,uuid,jsonb)','EXECUTE')") == 't'
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with tempfile.TemporaryDirectory() as td:
        config = Path(td) / "postgrest.conf"
        config.write_text(f'db-uri = "postgresql://{login}@/{db}?host={os.environ["PGHOST"]}&port={os.environ.get("PGPORT","5432")}"\n'
                          f'db-schemas = "public"\ndb-anon-role = "anon"\nserver-host = "127.0.0.1"\nserver-port = {port}\njwt-secret = "{secret}"\n')
        origin = f"http://127.0.0.1:{port}"
        service = token(dict(role="service_role", exp=int(time.time()) + 600))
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
            fixture = dict(origin=origin, service=service, moment=moment, users=users,
                           tokens={r: secrets.token_urlsafe(32) for r in users})
            subprocess.run(["node","--import","tsx/esm",str(Path(__file__).with_name("exercise_seats.mjs"))],
                           env=os.environ | {"ROAM_FIXTURE":json.dumps(fixture),"PGDATABASE":db,"ROAM_TRACE":str(trace)},
                           cwd=api, check=True)
            subprocess.run([sys.executable, str(Path(__file__).with_name("replay_native_seats.py")), str(args.reference), str(trace)], check=True)
        finally:
            gateway.terminate()
            gateway.wait(timeout=10)
finally:
    subprocess.run(["dropdb",db], check=True)
    query("DROP ROLE IF EXISTS "+login, "postgres")
