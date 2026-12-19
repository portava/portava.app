"""Read-only RAB catalog capture, crosswalk, and offline verification."""
import argparse
import csv
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
API = ROOT / "artifacts/api-server"
REF = "ajrurzioarfkagpuxfnb"
HOST = f"db.{REF}.supabase.co"
FIXTURE = "rab_settlement_release_4140"
PERMISSIONS = HERE.parent / "target-permission-check.sql"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def read(path):
    return json.loads(path.read_text())


def candidate():
    scopes = ["artifacts/api-server/src", "artifacts/api-server/migrations",
              "artifacts/api-server/baseline", "artifacts/api-server/package.json",
              "pnpm-lock.yaml", str(HERE.relative_to(ROOT)), str(PERMISSIONS.relative_to(ROOT))]
    scopes.extend(["docs/qualification/rab/policy-fixtures.json", ".github/workflows/beta-db.yml", ".github/workflows/live-db.yml"])
    names = subprocess.check_output(["git", "ls-files", "-z", "--cached", "--others",
                                     "--exclude-standard", "--", *scopes], cwd=ROOT).split(b"\0")
    tree = hashlib.sha256()
    for name in sorted(set(filter(None, names))):
        path = ROOT / os.fsdecode(name)
        if path.is_file():
            tree.update(name + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return dict(revision=subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT,
                                                text=True).strip(), source_sha256=tree.hexdigest())


def inventory():
    with (HERE / "inventory.csv").open() as source:
        rows = list(csv.DictReader(source))
    if len({r['scan_key'] for r in rows}) != 76 or sum(int(r['original_51']) for r in rows) != 51:
        raise ValueError("inventory identity mismatch")
    return rows


def runtime_contracts():
    """Use the application's reviewed data. Never execute checkout JS with auditor credentials."""
    path = API / "src/lib/capability/v2MigrationContracts.ts"
    source = path.read_text()
    marker = "export const migrationContracts:"
    if source.count(marker) != 1:
        raise ValueError("unexpected runtime contract source")
    literal = source.split(marker)[1].split("=", 1)[-1].strip().removesuffix(";")
    entries = json.loads(re.sub(r",\s*\]$", "]", literal))
    files, by_key = {}, {}
    for filename, checksum, objects in entries:
        if not any(key.startswith(("rab_", "rent_buddy_")) for key in objects):
            continue
        if (filename in files or not re.fullmatch(r"\d{4}_[A-Za-z0-9_]+\.sql", filename)
                or digest((API / "src/migrations" / filename).read_bytes()) != checksum):
            raise ValueError("invalid or stale RAB runtime contract: " + filename)
        files[filename] = checksum
        for key in objects:
            by_key.setdefault(key, []).append(filename)
    mapping = {}
    for row in inventory():
        key = row["scan_key"]
        # New tables gate every column. Existing tables gate the added fields.
        mapping[key] = sorted(set(by_key.get(key, []) + by_key.get(key.partition(".")[0], [])))
        if not mapping[key] and key != "rent_buddy_earnings_ledger.platform_fee_basis_points":
            raise ValueError("unmapped RAB read site: " + key)
    return files, mapping


def runtime_issues(rows):
    required, _ = runtime_contracts()
    observed = {}
    for row in rows:
        observed.setdefault(row["filename"], []).append(row["checksum"])
    return ["missing or unproven runtime migration: " + name for name, checksum in required.items()
            if observed.get(name) != [checksum]]


def connection(mode):
    allowed = ["PATH", "LANG", "LC_ALL", "HOME", "PGUSER", "PGPASSFILE", "PGPASSWORD", "PGSSLROOTCERT"]
    env = {k: os.environ[k] for k in allowed if k in os.environ}
    if mode == "production":
        if not env.get("PGUSER") or not env.get("PGSSLROOTCERT"):
            raise ValueError("Set PGUSER to the authorized auditor and PGSSLROOTCERT to the approved CA file")
        env.update(PGHOST=HOST, PGPORT="5432", PGDATABASE="postgres", PGSSLMODE="verify-full",
                   PGGSSENCMODE="disable")
    else:
        host = os.environ.get("PGHOST", "")
        if not host.startswith("/"):
            raise ValueError("Local capture requires an explicit Unix socket")
        env.update(PGHOST=host, PGPORT=os.environ.get("PGPORT", "5432"), PGDATABASE=FIXTURE)
    env.update(PGCONNECT_TIMEOUT="10", PGOPTIONS="-c default_transaction_read_only=on")
    return env


def capture(mode, directory):
    env = connection(mode)
    build = candidate()
    # Fail atomically. Never publish a partial bundle or overwrite an earlier receipt.
    with TemporaryDirectory(dir=directory.resolve().parent) as temp:
        out = Path(temp) / "bundle"
        out.mkdir(mode=0o700)
        proc = subprocess.run(["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-f", str(HERE / "catalog.sql")],
                              env=env, check=True, stdout=subprocess.PIPE)
        data = {"relations": {}, "routines": {}}
        for line in proc.stdout.splitlines():
            (key, value), = json.loads(line).items()
            if key in ("routine", "relation"):
                group, field = ("routines", "signature") if key == "routine" else ("relations", "name")
                if value[field] in data[group]:
                    raise ValueError("duplicate catalog identity")
                data[group][value[field]] = value
            else:
                data[key] = value
        ident = data["identity"]
        if ident["database"] != env["PGDATABASE"] or ident["read_only"] != "on" or ident["isolation"] != "repeatable read":
            raise ValueError("unexpected connection identity or transaction")
        if mode == "production" and not ident["tls"]:
            raise ValueError("production TLS missing")
        migrations = data.get("provider_migrations", [])
        timestamps = [r["version"] for r in migrations if re.fullmatch(r"[0-9]{14}",r["version"])]
        serials = [int(r["version"]) for r in migrations if re.fullmatch(r"[0-9]{1,6}",r["version"])]
        application = [r for r in data.get("app_migrations", []) if re.fullmatch(r"[0-9a-f]{64}", r["checksum"])]
        last = max(application, key=lambda r:r["applied_at"], default=None)
        application_time = datetime.fromisoformat(last["applied_at"]).astimezone(timezone.utc).strftime("%Y%m%d%H%M%S") if last else None
        audited_head = max(filter(None, [max(timestamps,default=None), application_time]), default=None)
        heads = dict(snapshot_watermark=audited_head,provider_timestamp=max(timestamps, default=None),provider_serial=max(serials, default=None),
                     application_latest=last)
        snap = data.pop("snapshot")
        snap.update(capturedAt=ident["time"], projectRef=REF if mode == "production" else "local-fixture",
                    productionMigrationWatermark=audited_head)
        # Refuse a bundle if an object embeds a recognizable credential. Never
        # echo the matched value. Production captures stay in an owner-controlled directory.
        sensitive = re.compile(rb"postgres(?:ql)?://[^/@\s]+:[^/@\s]+@|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{12,}|sb_secret_[A-Za-z0-9_-]{12,}")
        if sensitive.search(proc.stdout):
            raise ValueError("catalog contains a possible embedded credential; release owner review required")
        write(out / "snapshot.json", snap)
        write(out / "catalog.json", data)
        write(out / "receipt.json", dict(environment=mode,project=snap["projectRef"],host=env["PGHOST"],
              database=ident["database"],captured_at=ident["time"],candidate=build,heads=heads,
              files={name:digest((out/name).read_bytes()) for name in ("catalog.json","snapshot.json")}))
        if directory.exists():
            raise ValueError(f"output already exists: {directory}")
        out.rename(directory)


def load_bundle(folder, mode):
    receipt = read(folder / "receipt.json")
    if receipt["candidate"] != candidate() or receipt["environment"] != mode:
        raise ValueError("wrong candidate or environment")
    for name in ("catalog.json","snapshot.json"):
        if digest((folder/name).read_bytes()) != receipt["files"][name]:
            raise ValueError(f"changed capture file {name}")
    data = read(folder/"catalog.json")
    snap = read(folder/"snapshot.json")
    ident = data["identity"]
    if receipt["database"] != ident["database"] or receipt["captured_at"] != ident["time"] or snap["capturedAt"] != ident["time"] or snap["projectRef"] != receipt["project"]:
        raise ValueError("catalog/snapshot/receipt identity mismatch")
    if ident["read_only"] != "on" or ident["isolation"] != "repeatable read" or ident["schema"] != "public":
        raise ValueError("invalid transaction evidence")
    if mode == "production" and (receipt["project"] != REF or receipt["host"] != HOST
                                 or not ident["tls"] or ident["database"] != "postgres"):
        raise ValueError("unexpected production identity")
    if mode == "local" and (ident["database"] != FIXTURE or receipt["project"] != "local-fixture"):
        raise ValueError("wrong local reference")
    return data, snap, receipt


def contracts(data, key):
    if key.endswith("()"):
        return {s:v for s,v in data["routines"].items() if v["name"] == "public." + key[:-2]}
    table, _, col = key.partition(".")
    relation = data["relations"].get("public." + table, {})
    if col:
        return relation.get("columns", {}).get(col, {})
    return relation


def crosswalk(data, output):
    rows = []
    _, mapping = runtime_contracts()
    test_path = "src/test/db/rabAppointmentBridge.db.test.ts"
    native = (API/test_path).read_text().splitlines()
    probes = {"rab_experience_editions":"rab_studio_edit", "rab_slot_watches":"rab_due_slot_watches",
              "rab_inventory_batches":"rab_read_inventory", "rab_inventory_requests":"rab_request_flexible_times",
              "rab_criteria_catalog":"rab_criteria_catalog", "rab_appointment_notices":"rab_claim_appointment_notices",
              "rab_pilot_enrollments":"rab_open_gap", "rent_buddy_offers":"rab_gap_plan",
              "rent_buddy_bookings":"rab_plan_confirm"}
    for entry in inventory():
        key = entry["scan_key"]
        value = contracts(data,key)
        kind = "routine" if key.endswith("()") else "column" if "." in key else "relation"
        subject = key.partition(".")[0].removesuffix("()")
        term = probes.get(subject,subject)
        where = next((n for n,line in enumerate(native,1) if re.search(r"\b"+re.escape(term)+r"\b",line)),None)
        behavior = f"{test_path}:{where} (owner workflow)" if where else None
        if subject == "rent_buddy_earnings_ledger":
            behavior = "src/test/rentBuddyCommissionBasisPoints.test.ts (commission and basis-point storage)"
        rows.append(dict(**entry, runtime_receipts=mapping[key], local_behavior=behavior, qualified="public."+key.removesuffix("()"), kind=kind,
                    contract=sorted(value) if kind=="routine" else value.get("type",value.get("kind")),
                    release_requirement="Required for the candidate read site when enabled",
                    check="Compare every overload, result, body, owner and EXECUTE" if kind=="routine" else
                    "Compare column/parent definition, grants, constraints, triggers, indexes, policies and dependent views",
                    catalog_key="routines" if kind=="routine" else "relations/public."+key.split(".")[0]))
    write(output,rows)


def verify(mode, folder, reference, report, owner_digest=None, collected_after=None):
    if mode == "production":
        if not owner_digest or owner_digest != digest((folder/"receipt.json").read_bytes()):
            raise ValueError("production requires the receipt SHA-256 received from the authorized owner")
        if not collected_after:
            raise ValueError("production requires the UTC start time of the capture request")
    actual, snap, receipt = load_bundle(folder,mode)
    expected, _, base = load_bundle(reference,"local")
    errors = []
    if any(not contracts(actual,r["scan_key"]) for r in inventory()):
        errors.append("one or more named prerequisites absent")
    if not contracts(actual,"rent_buddy_fee_rules.platform_fee_basis_points"):
        errors.append("missing companion commission column in the registered guard")
    for group in ("relations","routines","roles"):
        for key in sorted(expected[group].keys() | actual[group].keys()):
            if actual[group].get(key) != expected[group].get(key):
                errors.append(f"{group}/{key} differs from exercised candidate definition or permissions")
    if actual.get("live_policy_rows") != 0:
        errors.append("live rescue disabled state undocumented or unexpected policy present")
    # Independent invariants also run for the local reference verified against itself.
    roles = actual["roles"]
    for role in ("anon","authenticated"):
        if role not in roles or roles[role]["superuser"] or roles[role]["bypass_rls"]:
            errors.append("unexpected RLS bypass for "+role)
    for name in ("public.rent_buddy_reviews","public.rab_segment_correction_terms"):
        if not actual["relations"].get(name,{}).get("rls"):
            errors.append("row security missing on "+name)
    for role in ("anon","authenticated"):
        terms = actual["relations"].get("public.rab_segment_correction_terms",{})
        if terms.get("effective_grants",{}).get(role):
            errors.append("finance permissions for "+role)
        for column in terms.get("columns",{}).values():
            if column["effective"].get(role):
                errors.append("finance column permission for "+role)
                break
        for name in ("rab_review_segment_correction","rab_payment_case_evidence"):
            overloads = contracts(actual,name+"()")
            if not overloads or any(f["effective_execute"].get(role) for f in overloads.values()):
                errors.append("finance execution boundary "+name+"/"+role)
    guard_status = None
    if mode == "production":
        observed = datetime.fromisoformat(receipt["captured_at"])
        cutoff = datetime.fromisoformat(collected_after)
        if not observed.tzinfo or not cutoff.tzinfo or not cutoff <= observed <= datetime.now(timezone.utc):
            raise ValueError("receipt timestamp outside the requested capture interval")
        if not receipt["heads"]["provider_timestamp"] or not actual.get("app_migrations"):
            errors.append("missing authoritative migration history")
        # A matching catalog with only backfills would still cause the app
        # to withhold these calls. A local replay has no deployment ledger.
        errors.extend(runtime_issues(actual.get("app_migrations", [])))
        for row in actual.get("app_migrations",[]):
            if Path(row["filename"]).name != row["filename"]:
                errors.append("non-filename in application migration ledger")
                continue
            path = API/"src"/"migrations"/row["filename"]
            if path.is_file() and row["checksum"] != "backfill" and digest(path.read_bytes()) != row["checksum"]:
                errors.append("recorded migration checksum mismatch: "+row["filename"])
        guard = subprocess.run(["node","--import","tsx/esm","src/scripts/checkFlagSchemaPrerequisites.ts"],
             cwd=API,env={**os.environ,"FLAG_SCHEMA_SNAPSHOT":str((folder/"snapshot.json").resolve()),
             "FLAG_SCHEMA_APPLIED":str(API/"src/lib/capability/production-applied-migrations.json"),
             "EVENT_MENU_RANKING_MODE":"shadow"},stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        report.with_suffix(".flag-check.log").write_bytes(guard.stdout)
        guard_status=guard.returncode
        if guard_status:
            errors.append("flag-to-schema ratchet failed; inspect raw log before changing any KNOWN entry")
    result = "FAIL" if errors else "PASS"
    write(report,dict(status=result,scope=mode+" catalog comparison",candidate=base["candidate"],
                      receipt_sha256=digest((folder/"receipt.json").read_bytes()),issues=errors,flag_checker_exit=guard_status))
    return bool(errors)


def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cmd=cli.add_subparsers(dest="action", required=True)
    collect=cmd.add_parser("capture")
    collect.add_argument("mode",choices=["production","local"])
    collect.add_argument("directory",type=Path)
    check=cmd.add_parser("verify")
    check.add_argument("mode",choices=["production","local"])
    check.add_argument("directory",type=Path)
    check.add_argument("reference",type=Path)
    check.add_argument("report",type=Path)
    check.add_argument("--owner-receipt-sha256")
    check.add_argument("--collected-after",help="start of current capture request, ISO 8601 with timezone")
    walk=cmd.add_parser("crosswalk")
    walk.add_argument("reference",type=Path)
    walk.add_argument("report",type=Path)
    args=cli.parse_args()
    if args.action=="capture":
        capture(args.mode,args.directory)
    elif args.action=="verify":
        return verify(args.mode,args.directory,args.reference,args.report,args.owner_receipt_sha256,args.collected_after)
    else:
        crosswalk(load_bundle(args.reference,"local")[0],args.report)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
