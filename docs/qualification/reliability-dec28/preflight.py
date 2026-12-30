"""Offline cross-check for the reviewed Dec 28 batch, including rollback bytes."""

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
FORWARD_PIN = "e1e5e81ee102ceaf4ee2111c09fe8142376054144ca3a106119ad533c45d6a92"
ROLLBACK_PIN = "ca1d58984a82331f441805466205caf52a02e3e6823d9536e683435a03430a97"
RESTORE_PIN = "f0f6b34c13b1694d46d1dba76b0320fecc9f8a6e12e8915e8a06844df899639f"
INVENTORY = {
    MIG: "e629ba6f8d590ad11eecc00860f3b42e1148bc686041490dd31ccdb6c2e6474f",
    UNDO: "4672d8bc30c36f520a19788d6c34460065896b76d72e085ecbbecbb8fe3a1f36",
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
    csvdata = read(CROSS / "dec28-reconciled.csv")
    pin(csvdata, FORWARD_PIN, "forward plan")
    raw = read(CROSS / "dec28-reconciled-rehearsal.jsonl")
    pin(raw, RESTORE_PIN, "restore results")
    pins = read(HERE.relative_to(ROOT) / "rollback.sha256")
    pin(pins, ROLLBACK_PIN, "rollback manifest")
    reverse = {f: h for h, f in (line.split("  ") for line in pins.decode().splitlines())}
    rows = list(csv.DictReader(io.StringIO(csvdata.decode())))
    names = [row["migration"] for row in rows]
    files = [row["rollback_file"] for row in rows]
    if len(names) != 147 or len(set(names)) != 147 or set(files) != set(reverse) or len(reverse) != 146:
        raise ValueError("plan membership")
    pair = [r["migration"][:4] for r in rows if files.count(r["rollback_file"]) > 1]
    if pair != ["4362", "4387"]:
        raise ValueError("unexpected rollback pairing")
    errors = []
    # A new number outside the old plan also needs review, even when it
    # doesn't conflict with a number in the 147 of the record.
    for directory, digest in INVENTORY.items():
        listing = sorted(p.name for p in (root / directory).glob("*.sql"))
        if sha256("\n".join(listing).encode()).hexdigest() != digest:
            errors.append(f"SQL inventory changed in {directory}")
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
    for evidence in restore:
        report = evidence["report"]
        reapply = report["reapply"]
        if (
            evidence["plan"] != "verified"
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
