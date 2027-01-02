"""Run the Telegraph acceptance and pair schedules against an empty local PostgreSQL 17."""
import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--withdrawals-only", action="store_true", help="Run just the cancellation schedules")
    parser.add_argument("--observer", nargs="?", const="", metavar="CASES",
                        help="Run the connected app observer against two API workers, optionally only the cases matching a pattern")
    args = parser.parse_args()
    here = Path(__file__).resolve().parent
    api = here.parents[3] / "artifacts/api-server"
    pg = Path(os.environ.get("PG_BIN", "/opt/homebrew/opt/postgresql@17/bin"))
    node = shutil.which("node")
    if not node or not (pg / "initdb").is_file():
        raise SystemExit("Install the project's Node runtime and set PG_BIN to the PostgreSQL 17 bin directory.")
    with tempfile.TemporaryDirectory(prefix="telegraph-", dir=os.environ.get("LAB_TMP", "/tmp")) as tmp:
        data = Path(tmp) / "data"
        env = dict(PATH=os.pathsep.join([str(Path(node).parent), "/usr/bin", "/bin"]),
                   HOME=tmp, TMPDIR=tmp, LC_ALL="C", TZ="UTC")

        def local(*args):
            subprocess.run(args, env=env, cwd=api, check=True)

        local(pg / "initdb", "-U", "lab", "-D", data, "--auth-local=trust", "--auth-host=reject", "-E", "UTF8")
        ctl = [pg / "pg_ctl", "-D", data, "-w"]
        local(*ctl, "-l", Path(tmp) / "postgres.log", "-o", f"-c listen_addresses='' -k {tmp}", "start")
        try:
            env.update(LAB_PG=tmp, EVENT_MENU_RANKING_MODE="shadow",
                       SUPABASE_URL="http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY="dummy")
            if args.observer is not None:
                local(node, "--import", "tsx/esm", here / "observer.mts", args.observer)
                return
            suites = [here / "withdrawals.test.mts"]
            if not args.withdrawals_only:
                suites.extend([here / "interleavings.test.mts", "src/test/messagingAcceptInterruption.test.ts",
                               "src/test/messagingAcceptRaces.test.ts", "src/test/reviewAccept.test.ts", "src/test/reviewLease.test.ts"])
            local(node, "--import", "tsx/esm", "--test", "--test-concurrency=2", *suites)
        finally:
            local(*ctl, "-m", "fast", "stop")


if __name__ == "__main__":
    main()
