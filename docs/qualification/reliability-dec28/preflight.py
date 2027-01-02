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
APPROVED_PIN = "4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657"
PRIOR_143_PIN = "06e80b26d15cf2e4e4a790a6f9f94fd61895c0c03c320b27cab2449f89a779ca"
ROLLBACK_PIN = "3e9d57850a85348ca1761bc0bffaccf6d6537a029ee1b9d12af9fe9b4e3ee838"
RESTORE_PIN = "c1083702a82f5e735f70c2aca01a103207b434c2b53c9dea17db440b61e7d46e"
PRIOR_143_ROLLBACK_PIN = "9c753ce6bd65eaf5330f79c9db7e38ce0043bde485a981c08f093e2ae2684101"
PRIOR_143_RESTORE_PIN = "3c26a46fbe1f2e7af1d7677d959715019cd49b40535b0e64e61e8182dec1ea6e"
QUALIFICATION_PIN = "4279c72076706aeb29a6f0bdb3b5046a4b771b64bfa441a8ce1a223109fc3657"
QUALIFIED_ROLLBACK_PIN = "e48fa2acaa3ce5d49e1d389ecc6d7672c1bb78aef787904d6544534c30800023"
QUALIFIED_RESTORE_PIN = "15de18d2f2324d60cff7eb11b55e6418db4f919ca2fef11a987e23195a2af225"
ADDITIONS = ["4476", "4477", "4480", "4482", "4483", "4491", "4492"]
# These two files have no approval and no recorded crosswalk rehearsal. The directory inventories below stay pinned without them.
UNQUALIFIED_PIN = "ff32ccaad1d29380a74231a9f32a1688b84b70c01d4101ab83f14b948ef2f050"
INVENTORY = {
    MIG: "7ed226f7481336663b826975e35b407e55f27ba6750401dcefc464180b3f699f",
    UNDO: "e659d9df45b7d7c075b7ff6a0516b105fd607fc03eb534c38a9d20447141c010",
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
    approved = checked(CROSS / "dec29-with-4485.csv", APPROVED_PIN, "approved file list")
    checked(CROSS / "dec28-through-4484-rehearsal.jsonl", RESTORE_PIN, "restore results")
    historical = manifest(checked(HERE.relative_to(ROOT) / "rollback.sha256", ROLLBACK_PIN, "rollback manifest"))
    checked(CROSS / "dec29-through-4492-rehearsal.jsonl", PRIOR_143_RESTORE_PIN, "prior 143-file restore")
    prior_143_reverse = manifest(checked(CROSS / "dec29-rollback-4492.sha256", PRIOR_143_ROLLBACK_PIN, "prior 143-file rollback"))
    current = checked(CROSS / "dec29-with-4485.csv", QUALIFICATION_PIN, "qualification plan")
    raw = checked(CROSS / "dec29-with-4485-rehearsal.jsonl", QUALIFIED_RESTORE_PIN, "qualification restore")
    reverse = manifest(checked(CROSS / "dec29-rollback-with-4485.sha256", QUALIFIED_ROLLBACK_PIN, "qualification rollback"))
    rows = list(csv.DictReader(io.StringIO(current)))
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
    if len(prior) != 136 or len(prior_rows) != 143 or len(approved_rows) != 144:
        raise ValueError("approved file count")
    verify_extension(prior, prior_rows, ADDITIONS)
    verify_extension(prior_rows, approved_rows, ["4485"])
    qualification_only = verify_extension(approved_rows, rows, [])
    if len(historical) != 135 or len(prior_143_reverse) != 142 or not (
        historical.items() <= prior_143_reverse.items() <= reverse.items()
    ):
        raise ValueError("approved rollback scripts changed")
    names = [row["migration"] for row in rows]
    files = [row["rollback_file"] for row in rows]
    if (
        len(names) != 144
        or len(set(names)) != len(names)
        or set(files) != set(reverse)
        or len(reverse) != 143
        or any(r["position"] != str(i) or r["missing_claims"] != "not read" for i, r in enumerate(rows, 1))
    ):
        raise ValueError("plan membership")
    pair = [r["migration"][:4] for r in rows if files.count(r["rollback_file"]) > 1]
    if pair != ["4362", "4387"]:
        raise ValueError("unexpected rollback pairing")
    errors = []
    # Even a new file without a number collision needs review.
    held = json.loads(checked(CROSS / "jan02-retention-unqualified.json", UNQUALIFIED_PIN, "unqualified inventory"))["files"]
    held_names = [r["migration"] for r in held]
    if set(held_names) & set(names):
        raise ValueError("a migration of the unqualified inventory is in the qualified list")
    for directory, digest in INVENTORY.items():
        key, checksum = ("migration", "sha256") if directory == MIG else ("rollback_file", "rollback_sha256")
        extra = {r[key] for r in held}
        listing = {p.name for p in (root / directory).glob("*.sql")}
        # Without exactly these files, the directory must still be the one of the rehearsal.
        if not extra <= listing or sha256("\n".join(sorted(listing - extra)).encode()).hexdigest() != digest:
            errors.append(f"SQL inventory changed in {directory}")
        for row in held:
            path = directory / row[key]
            try:
                pin(read(path), row[checksum], str(path))
            except (FileNotFoundError, ValueError) as e:
                errors.append(str(e))
    for name, h in reverse.items():
        path = UNDO / name
        try:
            pin(read(path), h, str(path))
        except (FileNotFoundError, ValueError) as e:
            errors.append(str(e))
    for r in rows:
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
        if path.name not in reverse and any(f"-{n}-" in path.name for n in prefixes):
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
            or evidence["ran"] != 139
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
        qualification_only=qualification_only,
        outside_qualification=held_names,
        forward=len(rows),
        reverse=len(reverse),
        paired=pair,
        retained=[r["migration"][:4] for r in rows if r["receipt_retained"] == "yes"],
        refused=[r["migration"][:4] for r in rows if "REFUSED" in r["replay_rollback_result"]],
        restore_versions=[r["pg"] for r in restore],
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
