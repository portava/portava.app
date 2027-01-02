"""Replay the master capacity oracle against the TypeScript occurrence projection."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

parser = argparse.ArgumentParser()
parser.add_argument("reference", type=Path, help="Directory containing the frozen live_eval.py")
parser.add_argument("output", type=Path)
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
sys.dont_write_bytecode = True
sys.path.insert(0, str(args.reference.resolve()))
import live
import live_eval

inputs = args.output / "capacity-inputs.jsonl"
expected = args.output / "capacity-reference.jsonl"
observed = args.output / "capacity-app.jsonl"
app = Path(__file__).resolve().parents[3] / "artifacts/api-server"

def snapshot(p):
    return dict(capacity=p.capacity, starts=p.starts, ends=p.ends, requestUntil=p.request_until,
                decisionUntil=p.decision_until, meetUntil=p.meet_until, open=p.open,
                active=p.active, started=p.started, allowLate=p.allow_late, waitlistEnabled=p.waitlist_enabled,
                checkpoint=p.checkpoint, hosts=list(p.hosts),
                members=[dict(actor=who, **vars(m)) for who, m in p.members.items()])

with inputs.open("w") as stream, expected.open("w") as reference:
    def record(plan, actor, party, now):
        stream.write(json.dumps(dict(plan=snapshot(plan), actor=actor, party=party, now=now)) + "\n")
        view = live.get_join_view(plan, actor, party, now)
        reference.write(json.dumps(view) + "\n")
        return view["status"]

    with patch.object(live_eval, "get_cta", record):
        count = live_eval.capacity_oracle()

    # Exercise the entry-owner states that the new-guest capacity oracle does not visit.
    total = count
    for state in ("approved", "checked_in", "held", "reconfirm", "waitlisted", "pending", "expired", "withdrawn", "closed"):
        for revision in (1, 2):
            for opened in (True, False):
                plan = live.Plan(checkpoint=2, open=opened)
                plan.members["viewer"] = live.Entry(2, state, revision, 110)
                for now in (-1, 0, 99, 100, 109, 110, 115, 124, 125, 139, 140):
                    for actor in ("viewer", "host", "new"):
                        record(plan, actor, 2, now)
                        total += 1

with observed.open("w") as stream:
    subprocess.run(["npm", "run", "--silent", "qualify:roam-availability", "--", str(inputs.resolve())],
                   cwd=app, stdout=stream, check=True)

with expected.open() as left, observed.open() as right:
    mismatches = [i for i, (a, b) in enumerate(zip(left, right, strict=True), start=1)
                  if json.loads(a) != json.loads(b)]
with inputs.open("rb") as stream:
    digest = hashlib.file_digest(stream, "sha256").hexdigest()
print(json.dumps(dict(capacity_oracle=count, member_and_host_cases=total-count, comparisons=total,
                      mismatches=mismatches, input_sha256=digest), indent=2))
sys.exit(bool(mismatches))
