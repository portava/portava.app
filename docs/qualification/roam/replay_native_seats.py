"""Project the mounted API trace through the v2 master's unchanged native owner."""
from datetime import datetime
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
from live import Plan, occupied, submit

trace = json.loads(Path(sys.argv[2]).read_text())
def epoch(text):
    return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp())

terms = trace["terms"]
plan = Plan(capacity=terms["capacity"], starts=epoch(terms["startsAt"]), ends=epoch(terms["endsAt"]),
            request_until=epoch(terms["requestUntil"]), decision_until=epoch(terms["decisionUntil"]),
            meet_until=epoch(terms["meetUntil"]), started=False, allow_late=terms["allowLate"],
            waitlist_enabled=terms["waitlistEnabled"], hosts=(trace["host"], *terms["cohosts"]))
results = []
for i, step in enumerate(trace["steps"], 1):
    cmd = step["command"]
    op = "resize_pending" if cmd["action"] == "resize" else cmd["action"]
    actor = step["actor"]
    subject = cmd.get("bookerId", actor)
    t = epoch(step["recordedAt"])
    outcome = submit(plan, t, actor, subject, op, cmd["checkpoint"], cmd.get("party", 1),
                     new_meet=epoch(cmd["meetUntil"]) if "meetUntil" in cmd else None,
                     expected_party=cmd.get("expectedParty"))
    result = dict(outcome=outcome, remaining=plan.capacity-occupied(plan,t) if plan.active else 0,
                  checkpoint=plan.checkpoint)
    results.append(result)
    if result != step["app"]:
        raise AssertionError(f"Step {i}, {op}: native {result}, app {step['app']}")
print(json.dumps(dict(matched_steps=len(results), fields=["outcome","remaining","checkpoint"],
                      source="v2 native live.submit and occupied", results=results)))
