"""Compare the local Discovery outcome lab to the original v2 EvidenceStore."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ref, frozen, capture = map(Path, sys.argv[1:])
root = next(p for p in ref.parents if (p / "baseline_manifest.json").is_file())
manifest = json.loads((root / "baseline_manifest.json").read_text())["files"]
for name in ("__init__.py", "common.py", "evidence.py"):
    module = ref / "pde" / name
    if hashlib.sha256(module.read_bytes()).hexdigest() != manifest[str(module.relative_to(root))]:
        raise ValueError("Reference digest mismatch")
sys.path.insert(0, str(ref))
from pde.common import PDEError
from pde.evidence import EvidenceStore


def reference(case):
    actor, item, now = case["actor"], case["item"], case["now"]
    body = case["request"]
    if not case["selected"]["token"] or "recommendation_id" not in body:
        # There is no valid stamped request to submit. Never manufacture one.
        return "outside_reference", None, None
    with TemporaryDirectory() as tmp, EvidenceStore(Path(tmp) / "evidence.sqlite") as store:
        store.register_actor(actor, "lab", qualified=True)

        def serve(row):
            store.record_response(row["id"], actor, row["session"], "discovery", "lab-v2", [
                dict(recommendation_id=row["token"], candidate_id=item, position=1)
            ], row["served"], now + 300)
            if row["visible"] is not None:
                store.append("view-" + row["id"], actor, row["session"], row["token"],
                             "visible_impression", row["visible"], row["visible"])

        def send(session):
            try:
                return store.append(body["client_event_id"], actor, session, body["recommendation_id"],
                                    body["outcome"], now, now)["status"]
            except PDEError as error:
                return error.code

        serve(case["selected"])
        if case["includeOther"]:
            serve(case["other"])
        verdict = send(body["session_id"])
        if case["kind"] == "delayed":
            store.append("late-visible", actor, body["session_id"], body["recommendation_id"],
                         "visible_impression", now + 1, now + 1)
        if verdict != "accepted":
            return verdict, None, None
        if not case["includeOther"]:
            serve(case["other"])
        return verdict, send(body["session_id"]), send(case["other"]["session"])


cases = json.loads(frozen.read_text())
app = [entry for entry in json.loads(capture.read_text())["evidence"] if entry["schedule"].startswith("legacy-")]
assert cases == [entry["input"] for entry in app] and len(cases) == 28
print("inputs", hashlib.sha256(frozen.read_bytes()).hexdigest())
differences = []
shared = allowed = 0
for entry in app:
    case = entry["input"]
    verdict, replay, changed = reference(case)
    if verdict != "outside_reference":
        shared += 1
        assert (verdict == "accepted") == case["expected"]
    accepted = entry["first"]["status"] == 200
    credited = entry["after"]["shift"]["positive"]
    match = accepted == case["expected"] and credited == int(case["expected"])
    if case["expected"]:
        allowed += 1
        receipt = entry["replay"]
        assert replay == "replayed" and changed == "EXPOSURE_BINDING_MISMATCH"
        match &= receipt["again"]["status"] == 200 and receipt["again"]["body"] == {"ok": True, "duplicate": True}
        match &= receipt["changed"]["status"] == 409 and receipt["final"] == receipt["retained"]
    if not match:
        differences.append(case["name"])
    print(case["name"], verdict, entry["first"]["status"], "positive", credited, "match", match)
print("shared", shared, "outside", len(cases)-shared, "visible controls", allowed, "mismatches", differences)
assert shared == 20 and allowed == 8 and not differences
