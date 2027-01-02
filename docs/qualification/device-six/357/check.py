"""Exercise only the direct-chat checks in a private, short-lived PostgreSQL cluster."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

here = Path(__file__).resolve().parent
api = here.parents[3] / "artifacts" / "api-server"
pg = Path(os.environ.get("PG_BIN", "/opt/homebrew/opt/postgresql@17/bin"))
node = Path(shutil.which("node") or "node").absolute()
parser = argparse.ArgumentParser()
checks = parser.add_mutually_exclusive_group()
checks.add_argument("--races-only", action="store_true")
checks.add_argument("--routes-only", action="store_true")
checks.add_argument("--sql-only", action="store_true")
checks.add_argument("--client-only", action="store_true")
args = parser.parse_args()
with tempfile.TemporaryDirectory(prefix="r357-", dir="/private/tmp") as directory:
    root = Path(directory)
    env = dict(HOME=directory, TMPDIR=directory, PATH=f"{node.parent}:/usr/bin:/bin",
               LC_ALL="C", TZ="UTC", LAB_PG=directory, EVENT_MENU_RANKING_MODE="shadow",
               SUPABASE_URL="http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY="dummy")

    def run(*cmd):
        return subprocess.run(cmd, cwd=api, env=env, check=True)

    if args.client_only:
        run(node, "--import", "tsx/esm", "--test", "--test-timeout=60000", "--test-name-pattern=#357", "src/test/messagingThreadRejoinWrite.test.ts")
        raise SystemExit(0)

    run(pg / "initdb", "-U", "lab", "-D", root / "data", "--auth-local=trust", "--auth-host=reject", "-E", "UTF8")
    ctl = [pg / "pg_ctl", "-w", "-D", root / "data"]
    run(*ctl, "-l", root / "postgres.log", "-o", f"-c listen_addresses='' -k {directory}", "start")
    try:
        tests = ["src/test/messagingAcceptUnfinishedListed.test.ts"]
        if args.races_only:
            tests.insert(0, "--test-name-pattern=#357")
        else:
            tests.extend(["src/test/messagingThreadRejoinWrite.test.ts", "src/test/messagingAcceptRaces.test.ts"])
            tests.insert(0, "--test-name-pattern=#357|archived and left|someone leaves while the accept|both are in one|old conversation|a failed rejoin|lost rejoin reply")
            if args.sql_only:
                tests = []
            if not args.routes_only:
                tests.append(here / "rejoin.test.mts")
        run(node, "--import", "tsx/esm", "--test", "--test-concurrency=2", "--test-timeout=180000", *tests)
    finally:
        run(*ctl, "-m", "fast", "stop")
