"""Offline cross-check for the approved list and the separate local qualification, including rollback bytes."""

from pathlib import Path
from hashlib import sha256
import csv
import io
import json
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CROSS = Path("docs/qualification/migration-crosswalk-dec18")
MIG = Path("artifacts/api-server/src/migrations")
UNDO = Path("db/rollback")
DEC28_FORWARD_PIN = "6adf9ff97d7f20167c124ee5fd1be66ebc0fbab4dff5c5a42ee3b8c991bba555"
# The owner approves an exact file list independently of future local qualifications.
APPROVED_PIN = "4734ba059a3999302042abaa3fc3d1db4cc5e30ebea7b4409ac3dffc9f8d6034"
PRIOR_151_PIN = "6a6ca3966ef599cffe68c7371832f623dd70b194c13fa4993593105ece0f244c"
PRIOR_144_PIN = "4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657"
PRIOR_143_PIN = "06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca"
ROLLBACK_PIN = "3e9d57850a85348ca1761bc0bffaccf6d6537a029ee1b9d12af9fe9b4e3ee838"
RESTORE_PIN = "c1083702a82f5e735f70c2aca01a103207b434c2b53c9dea17db440b61e7d46e"
PRIOR_143_ROLLBACK_PIN = "9c753ce6bd65eaf5330f79c9db7e38ce0043bde485a981c08f093e2ae2684101"
PRIOR_143_RESTORE_PIN = "3c26a46fbe1f2e7af1d7677d959715019cd49b40535b0e64e61e8182dec1ea6e"
PRIOR_144_ROLLBACK_PIN = "e48fa2acaa3ce5d49e1d389ecc6d7672c1bb78aef787904d6544534c30800023"
PRIOR_144_RESTORE_PIN = "15de18d2f2324d60cff7eb11b55e6418db4f919ca2fef11a987e23195a2af225"
APPROVED_ROLLBACK_PIN = "b9658e7f548aec47b568291daa0e45c0f3559b940e8d1a10514e884b4e1ef363"
APPROVED_CONTROLS_PIN = "c886079fce9009f609e5ed8dc0124350d95bad2e2e812bb1c313556ca30ee02e"
# The local rehearsal of 162 files. It approves nothing: the files beyond the approved 160 are reported as such.
QUALIFICATION_PIN = "7050278d60637228f2158501cb7b43ecb3477a54763f7e34f8dca4d3b8ddcd6c"
LOCAL_ROLLBACK_PIN = "06ac0189affb3dc31a9038c2ed94326edbdc37928c3efe3daad222ac9d80e5d0"
LOCAL_CONTROLS_PIN = "dec4f6240b8e60f38a3533d197c8289f6f2cae00000d60f7266e764ab2f7bfe0"
QUALIFIED_ROLLBACK_PIN = "453708d8b18a19e87deb1b0091251140eef467e69f9f6cae4361e327145e62f5"
QUALIFIED_RESTORE_PIN = "63850519ec3d27e7cbda5f23e39e3a8ef8f36075a0f6ff476cbf1aebe407514e"
STAMPS_AND_DISCOVERY = ["4463", "4464", "4465", "4493", "4494", "4495", "4496"]
ADDITIONS = ["4476", "4477", "4480", "4482", "4483", "4491", "4492"]
DECEMBER_31 = ["4486", "4487", "4488", "4490", "4497", "4498", "4499", "4500", "4501"]
NOT_APPROVED = ["4466", "4505"]
INVENTORY = {
    MIG: "b372507e0bf6878fd56a335dd793d4dd1e193145d87cc047a3a64c6bdc9ab2c7",
    UNDO: "9b4507e7ee38eaaf0b8ffe4391e3273a5645c43a835eedc880e966b42f893272",
}


def pin(data, expected, label):
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"{label} differs from the reviewed record")


def inspect(root=ROOT, read=None):
    def local(path):
        p = root / path
        if p.is_symlink() or root.resolve() not in p.resolve().parents:
            raise ValueError(f"Unexpected source path {path}")
        return p.read_bytes()

    read = read or local

    def checked(path, digest, label):
        data = read(path)
        pin(data, digest, label)
        return data.decode()

    def manifest(text):
        return {f: h for h, f in (line.split("  ") for line in text.splitlines())}

    previous = checked(CROSS / "dec28-through-4484.csv", DEC28_FORWARD_PIN, "December 28 plan")
    prior_143 = checked(CROSS / "dec29-through-4492.csv", PRIOR_143_PIN, "prior 143-file list")
    prior_144 = checked(CROSS / "dec29-with-4485.csv", PRIOR_144_PIN, "prior 144-file list")
    approved = checked(CROSS / "dec29-local-4501.csv", APPROVED_PIN, "approved file list")
    checked(CROSS / "dec28-through-4484-rehearsal.jsonl", RESTORE_PIN, "restore results")
    historical = manifest(checked(HERE.relative_to(ROOT) / "rollback.sha256", ROLLBACK_PIN, "rollback manifest"))
    checked(CROSS / "dec29-through-4492-rehearsal.jsonl", PRIOR_143_RESTORE_PIN, "prior 143-file restore")
    prior_143_reverse = manifest(checked(CROSS / "dec29-rollback-4492.sha256", PRIOR_143_ROLLBACK_PIN, "prior 143-file rollback"))
    checked(CROSS / "dec29-with-4485-rehearsal.jsonl", PRIOR_144_RESTORE_PIN, "prior 144-file restore")
    prior_144_reverse = manifest(checked(CROSS / "dec29-rollback-with-4485.sha256", PRIOR_144_ROLLBACK_PIN, "prior 144-file rollback"))
    prior_151 = checked(CROSS / "dec29-through-4496.csv", PRIOR_151_PIN, "prior 151-file list")
    raw = checked(CROSS / "dec29-through-4496-rehearsal.jsonl", QUALIFIED_RESTORE_PIN, "qualification restore")
    reverse = manifest(checked(CROSS / "dec29-rollback-4496.sha256", QUALIFIED_ROLLBACK_PIN, "qualification rollback"))
    rows = list(csv.DictReader(io.StringIO(prior_151)))
    approved_rows = list(csv.DictReader(io.StringIO(approved)))

    # A new migration can move positions. All other columns and relative order stay fixed.
    def verify_extension(before, after, extras):
        names = {r["migration"] for r in before}
        retained = [r for r in after if r["migration"] in names]
        added = [r["migration"][:4] for r in after if r["migration"] not in names]
        if added != extras or [dict(r, position="") for r in retained] != [dict(r, position="") for r in before]:
            raise ValueError("approved rows changed")
        return added

    prior = list(csv.DictReader(io.StringIO(previous)))
    prior_rows = list(csv.DictReader(io.StringIO(prior_143)))
    prior_144_rows = list(csv.DictReader(io.StringIO(prior_144)))
    if len(prior) != 136 or len(prior_rows) != 143 or len(prior_144_rows) != 144 or len(rows) != 151 or len(approved_rows) != 160:
        raise ValueError("approved file count")
    verify_extension(prior, prior_rows, ADDITIONS)
    verify_extension(prior_rows, prior_144_rows, ["4485"])
    verify_extension(prior_144_rows, rows, STAMPS_AND_DISCOVERY)
    if len(historical) != 135 or len(prior_143_reverse) != 142 or len(prior_144_reverse) != 143 or not (
        historical.items() <= prior_143_reverse.items() <= prior_144_reverse.items() <= reverse.items()
    ):
        raise ValueError("approved rollback scripts changed")
    names = [row["migration"] for row in rows]
    files = [row["rollback_file"] for row in rows]
    if (
        len(names) != 151
        or len(set(names)) != len(names)
        or set(files) != set(reverse)
        or len(reverse) != 150
        or any(r["position"] != str(i) or r["missing_claims"] != "not read" for i, r in enumerate(rows, 1))
    ):
        raise ValueError("plan membership")
    pair = [r["migration"][:4] for r in rows if files.count(r["rollback_file"]) > 1]
    if pair != ["4362", "4387"]:
        raise ValueError("unexpected rollback pairing")
    errors = []

    def verify_controls(items, count):
        if [entry["pg"].split(".")[0] for entry in items] != ["16", "17"]:
            raise ValueError("missing candidate restore version")
        for item in items:
            restored = item["restore"]
            reapplied = restored["reapply"]
            if (restored["facts"] or restored["tables"] or not restored["receiptsSame"]
                    or reapplied["applied"] != count or reapplied["stoppedAt"] or reapplied["tables"]
                    or reapplied["facts"] or not reapplied["receiptsSame"] or item["problems"]):
                raise ValueError("candidate restore evidence")

    # The approved 160 files keep the scripts and the results they were approved with.
    verify_extension(rows, approved_rows, DECEMBER_31)
    approved_reverse = manifest(checked(CROSS / "dec29-rollback-4501.sha256", APPROVED_ROLLBACK_PIN, "approved rollback manifest"))
    if (len(approved_reverse) != 159 or set(approved_reverse) != {r["rollback_file"] for r in approved_rows}
            or any(approved_reverse[k] != h for k, h in reverse.items())):
        raise ValueError("approved rollback scripts changed")
    verify_controls(json.loads(checked(CROSS / "dec29-controls-4501.json", APPROVED_CONTROLS_PIN, "approved controls")), 160)
    # Validate the new qualification independently, keeping the earlier
    # restore and rollback checks against their own historical pins.
    proposed = checked(CROSS / "jan01-local-4505.csv", QUALIFICATION_PIN, "qualification plan")
    proposals = list(csv.DictReader(io.StringIO(proposed)))
    rollback = manifest(checked(CROSS / "jan01-rollback-4505.sha256", LOCAL_ROLLBACK_PIN, "local rollback manifest"))
    controls = json.loads(checked(CROSS / "jan01-controls-4505.json", LOCAL_CONTROLS_PIN, "local controls"))
    if ([r["migration"] for r in proposals if r["migration"] in names] != names
            or len(proposals) != 162 or len(rollback) != 161
            or set(rollback) != {r["rollback_file"] for r in proposals}
            or any(rollback[k] != h for k, h in approved_reverse.items())):
        raise ValueError("unexpected candidate or rollback change")
    qualification_only = verify_extension(approved_rows, proposals, NOT_APPROVED)
    if any(r["position"] != str(i) or r["missing_claims"] != "not read" for i, r in enumerate(proposals, 1)):
        raise ValueError("qualification positions or live inventory changed")
    additional = [r for r in proposals if r["migration"] not in names]
    if [r["migration"][:4] for r in additional] != sorted(NOT_APPROVED + DECEMBER_31):
        raise ValueError("unexpected local additions")
    if any(r["replay_rollback_result"] != "ran" or r["receipt_retained"] != "no"
           or r["catalog_pg16"] != "0" or r["catalog_pg17"] != "0" for r in additional):
        raise ValueError("a new rollback failed to return to its baseline")
    verify_controls(controls, 162)
    # Even a new file without a number collision needs review.
    for directory, digest in INVENTORY.items():
        listing = sorted(p.name for p in (root / directory).glob("*.sql"))
        if sha256("\n".join(listing).encode()).hexdigest() != digest:
            errors.append(f"SQL inventory changed in {directory}")
    names = [r["migration"] for r in proposals]
    for name, h in rollback.items():
        path = UNDO / name
        try:
            pin(read(path), h, str(path))
        except (FileNotFoundError, ValueError) as e:
            errors.append(str(e))
    for r in proposals:
        path = MIG / r["migration"]
        try:
            pin(read(path), r["sha256"], str(path))
        except (FileNotFoundError, ValueError) as e:
            errors.append(str(e))
    # A second SQL file at a planned number needs a new order review.
    prefixes = {n[:4] for n in names}
    # Two pairs share numbers by owner decision D2. Require both exact
    # names and hashes. A third file with either number remains an error.
    shared = read(MIG / "SHARED_PREFIXES.json")
    pin(shared, "a8156897338233b5d5ffb2d4d865c2a42b856e04a809d2e77d29b1993ce942fa", "prefix rules")
    pin(
        read(MIG / "ORDER_OVERRIDES.json"),
        "b114a7e8e1d7bf67f22fb6720d9c91e1d198a0b4ee239f57a25349e238fbbb5c",
        "order and 4383 hold",
    )
    other = {
        name
        for pair in json.loads(shared)["shared"]
        if pair["apply_together"]
        for name in pair["files"]
        if name not in names
    }
    peers = {
        "4075_discovery_shadow_event_retention.sql": "07b668988e727b9e26f1c9cffd08e3f8e2add0e1907735af002ec6739e2e67f3",
        "4076_creator_booking_rate_publication.sql": "0a47847cce1b729b9f10f203ec5f1813ae96d282deb76ebdd5685d66c79e5f53",
    }
    if other != set(peers):
        raise ValueError("unreviewed pair")
    for file, digest in peers.items():
        pin(read(MIG / file), digest, file)
    for path in (root / MIG).glob("*.sql"):
        if path.name[:4] in prefixes and path.name not in names and path.name not in other:
            errors.append(f"unreviewed migration number collision: {path.name}")
    for path in (root / UNDO).glob("*-rollback.sql"):
        if path.name not in rollback and any(f"-{n}-" in path.name for n in prefixes):
            errors.append(f"unreviewed rollback candidate: {path.name}")
    restore = [json.loads(s) for s in raw.splitlines()]
    if [e["pg"].split(".")[0] for e in restore] != ["16", "17"]:
        raise ValueError("missing restore engine")
    for evidence in restore:
        report = evidence["report"]
        reapply = report["reapply"]
        if (
            evidence["plan"] != "verified"
            or evidence["arm"] != "shared-ci"
            or evidence["ran"] != 146
            or evidence["refused"] != 4
            or evidence["receiptsLeft"] != 8
            or reapply["pending"] != len(rows)
            or report["facts"]
            or report["tables"]
            or not report["receiptsSame"]
            or not reapply["receiptsSame"]
            or reapply["applied"] != len(rows)
            or reapply["facts"]
            or reapply["tables"]
            or reapply["stoppedAt"] is not None
        ):
            errors.append("restore or reapply mismatch")
    return dict(
        approved_forward=len(approved_rows),
        local_candidate=len(proposals),
        unapproved_files=[r["migration"] for r in proposals if r["migration"] not in {a["migration"] for a in approved_rows}],
        added_since_151=[r["migration"] for r in additional],
        qualification_only=qualification_only,
        forward=len(proposals),
        reverse=len(rollback),
        paired=pair,
        retained=[r["migration"][:4] for r in proposals if r["receipt_retained"] == "yes"],
        refused=[r["migration"][:4] for r in proposals if "REFUSED" in r["replay_rollback_result"]],
        restore_versions=[r["pg"] for r in controls],
        errors=errors,
        requires_backup=True,
        release_hold=True,
    )


def changed_drafts(old, new):
    """Compare file inventories only. Never access any other checkout."""

    def entries(path):
        with path.open(encoding="utf-8-sig", newline="") as fp:
            result = {}
            for row in csv.DictReader(fp):
                key = row["branch"], row["file"]
                if key in result or not all(key) or not row["content"]:
                    raise ValueError("Missing or ambiguous inventory entry")
                result[key] = row["content"]
            if not result:
                raise ValueError("Empty draft inventory requires manual review")
            return result

    a, b = entries(old), entries(new)
    changed = []
    for branch, path in sorted(set(a) | set(b)):
        key = (branch, path)
        if a.get(key) == b.get(key):
            continue
        kind = "source"
        if path.startswith(str(MIG) + "/") and path.endswith(".sql"):
            kind = "migration"
        elif path.startswith(str(UNDO) + "/") and path.endswith(".sql"):
            kind = "rollback"
        changed.append(dict(branch=branch, path=path, kind=kind, old=a.get(key), new=b.get(key)))
    return changed


if __name__ == "__main__":
    report = inspect()
    print(json.dumps(report, indent=2))
    sys.exit(bool(report["errors"]))
