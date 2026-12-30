"""Build a private, offline release report from the handoff and separate result files."""

from pathlib import Path
import argparse
import csv
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from preflight import ROOT, inspect, changed_drafts, pin

BASE = "56a13ccd60202179131ef8859318fc708a85c538"


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write_rows(path, data):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=data[0].keys())
        w.writeheader()
        for record in data:
            # Do not turn owner-supplied CSV notes into spreadsheet formulas.
            w.writerow(
                {
                    k: ("'" + s if s.lstrip().startswith(("=", "+", "-", "@")) else s)
                    for k, val in record.items()
                    for s in [str(val)]
                }
            )


def require(value, msg):
    if not value:
        raise ValueError(msg)


def claims(results, eligible, revision):
    grouped = defaultdict(dict)
    for line in results:
        key = int(line["item"])
        if key not in eligible:
            raise ValueError("Outside the handoff: " + str(key))
        require(line.get("baseline_revision", BASE) == BASE, "Different handoff revision")
        status = line["result"].strip().casefold()
        if status in ("", "pending review"):
            continue
        require(status in ("verified", "failed", "blocked", "in progress elsewhere"), "Unknown result")
        fields = (
            "tested_sha",
            "assignee",
            "environment_or_build",
            "checked_at",
            "evidence_link",
            "open_condition",
        )
        stamp = tuple(line.get(k, "").strip() for k in fields)
        grouped[key][(status, *stamp)] = line
    result = {}
    for key, group in grouped.items():
        outcomes = {stamp[0] for stamp in group}
        if len(outcomes) > 1:
            result[key] = "Resolve conflicting reports"
        elif "verified" in outcomes:
            revisions = {stamp[1] for stamp in group}
            if len(revisions) > 1:
                result[key] = "Compare tested revisions"
            elif any(
                not all(stamp[1:6]) or stamp[6] or stamp[1] not in (revision, BASE) for stamp in group
            ):
                result[key] = "Incomplete or different revision"
            elif revisions == {BASE}:
                result[key] = "Review baseline evidence"
            else:
                result[key] = "Review evidence"
        else:
            result[key] = next(iter(outcomes)).capitalize()
    return result


def impact(audit, changes):
    records = rows(audit / "Prior-verification-impact.csv")
    require(len(records) == len({r["item"] for r in records}) == 29, "prior review count")
    newer = {i["path"] for i in changes}
    output = []
    for r in records:
        item = int(r["item"])
        paths = r["changed_cited_files"].split(" | ")
        require(r["integrated"] == BASE, "prior review revision")
        file = Path(paths[0]).name
        if item == 373:
            action = "Extended the SDK concurrency check across six operations. Conflicting receipt rows now cause scoped refusal."
            evidence = "concurrency.json, cap-tests"
        elif file == "v2MigrationContracts.ts":
            action = "Existing contracts retained. The three additions cover 4467, 4469 and 4472. Four missing Buddy feature prerequisites were added and tested."
            evidence = "cap-tests, concurrency.json"
        elif file == "events.ts":
            if item in {34, 64, 66, 68, 206, 207, 223, 337}:
                action = "Reviewed link limits and late approvals against concurrent link use, denial and admission evidence."
            else:
                action = "Changes are confined to link previews and request decisions. The cited feature has no direct edit in these hunks."
            evidence = "prior db-merge, expanded-api, expanded-replay"
        elif file == "http.ts":
            action = "The change adds a Buddy review refusal code. No trip media permission rule changed here."
            evidence = "prior authors, api-merged-final"
        elif file == "requests.ts":
            action = "The edits target friend decisions. The trip invitation handlers cited here were not edited."
            evidence = "prior db-merge, join-test"
        elif file == "rollbackOrderGuards.db.test.ts":
            action = "The new 4467 before 4372 reversal check retains the 4374 guard. No Roam worker behavior changed in this test file."
            evidence = "prior db-merge, db-pair"
        elif item in (271, 272):
            action = "Booking owner retains this code. The 4372 reversal is fenced by 4467. Compare later Buddy drafts before any new acceptance."
            evidence = "prior db-merge, other-all-utf"
        else:
            raise ValueError("Unreviewed change " + str(item))
        output.append(
            dict(
                item=item,
                area=r["section"],
                scope="Impact review only",
                analysis=action,
                evidence=evidence,
                changed_files=r["changed_cited_files"],
                newer_same_path=" | ".join(sorted(set(paths) & newer)),
                overlapping_open_items=r["open_rows_citing_same_files"],
            )
        )
    return output


def measure(benchmarks):
    bursts = benchmarks["summary"]
    modes = (
        "ok",
        "missing",
        "wrong",
        "offline",
        "unreadable",
        "invalid",
        "conflict",
        "wrong-first",
        "duplicate",
        "triple",
    )
    expected = {(mode, n) for mode in modes for n in (5, 32, 128)} | {("timeout", 32)}
    ok = (
        len(bursts) == len(expected)
        and {(r["mode"], r["requests"]) for r in bursts} == expected
        and not benchmarks["faults"]
        and benchmarks["isolatedMismatchCases"] == 10
        and all(
            r["probes"] == 1
            and r["forwarded"] == (r["requests"] if r["mode"] == "ok" else 0)
            and r["statuses"] == ([200] if r["mode"] == "ok" else [503])
            and (r["mode"] not in ("offline", "invalid", "timeout", "unreadable") or r.get("recovered"))
            for r in bursts
        )
    )
    return ok, dict(
        primaryRequests=sum(r["requests"] for r in bursts),
        forwarded=sum(r["forwarded"] for r in bursts),
        recovered=sum(r.get("recovered") is True for r in bursts),
        healthyMs={r["requests"]: r["elapsedMs"] for r in bursts if r["mode"] == "ok"},
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for k in ("audit", "lab", "inventory", "out"):
        parser.add_argument("--" + k, required=True, type=Path)
    parser.add_argument("--results", type=Path, nargs="*", default=[])
    args = parser.parse_args()
    audit, lab, out = args.audit.resolve(), args.lab.resolve(), args.out.resolve()
    # This does not use the mtimes of two checkouts as proof of equivalent work.
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    paths = [*args.results, args.inventory]
    for p in paths:
        require(p.is_file() and not p.is_symlink(), "Missing or indirect input " + str(p))
    require(not out.exists(), "Use a fresh output folder to preserve earlier decisions")
    table = rows(audit / "Requirements.csv")
    require(
        len(table) == len({int(i["item"]) for i in table}) == 291, "expected the 291 unique requirements"
    )
    require(all(i["revision"] == BASE for i in table), "unknown integration snapshot")
    queue = rows(audit / "Claude-handoff/Verify-60.csv")
    pending = {int(i["item"]) for i in table if i["verification_in_scope"] == "0"}
    require(
        len(queue) == len(pending) == 60 and {int(i["item"]) for i in queue} == pending,
        "handoff differs from register",
    )
    statuses = claims([r for path in args.results for r in rows(path)], pending, sha)
    updates = [
        dict(
            item=r["item"],
            area=r["area"],
            work_group=r["work_group"],
            review_state=statuses.get(int(r["item"]), "Pending review"),
            next_check=r["next_verification"],
        )
        for r in queue
    ]
    changes = changed_drafts(audit / "final/Working-files.csv", args.inventory)
    risks = impact(audit, changes)
    require(not {r["item"] for r in risks} & pending, "Impact list overlaps outstanding work")
    controls = inspect()
    moves = [c for c in changes if c["kind"] in ("rollback", "migration")]
    benchmarks = json.loads((lab / "logs/concurrency.json").read_text())
    host = json.loads((lab / "hosted-review.json").read_text())
    checks = {}

    def log(name):
        return (lab / "logs" / name).read_text()

    checks["Rollback and migration integrity"] = not controls["errors"]
    checks["Receipt failure and recovery"], measurement = measure(benchmarks)
    checks["Disposable schema rehearsal and cleanup"] = (
        host["before"] == host["after"]
        and json.loads(log("host1-04.json"))["rows"] == [dict(loaded=537)]
        and "incomplete or changed parts" in log("set1-interrupted")
        and all(
            host["after"][k] == 0
            for k in (
                "rels",
                "routines",
                "users",
                "objects",
                "buckets",
                "scratch",
                "conflicts",
                "types",
                "other_sessions",
            )
        )
        and json.loads(log("host1-before.json"))["rows"]
        == json.loads(log("host1-after.json"))["rows"]
        == [
            dict(
                buckets=0,
                busy=0,
                funcs=0,
                objects=0,
                original=host["after"]["original"],
                rels=0,
                scratch=0,
                users=0,
                v=host["after"]["v"],
            )
        ]
        and json.loads(log("host1-80.json"))["rows"]
        == [dict(result="rolled back after 4399", remaining=0, original_restored=True)]
        and json.loads(log("host1-90.json"))["rows"] == [dict(removed=True)]
    )
    for name, key, count in [
        ("Capability and feature prerequisites", "cap-tests", 157),
        ("Census tests", "census-final", 253),
    ]:
        checks[name] = all(
            f"# {field} {n}" in log(key).splitlines()
            for field, n in [
                ("pass", count),
                ("tests", count),
                ("fail", 0),
                ("cancelled", 0),
                ("skipped", 0),
            ]
        )
    checks["Offline regression tests"] = "Ran 12 tests in " in log("offline") and log(
        "offline"
    ).strip().endswith("OK")
    checks["API TypeScript"] = log("ts-ok").strip() == "success"
    checks["Census gates and negative control"] = (
        set(log("accepted.rc").splitlines())
        == {
            k + " 0"
            for k in ("Freshness", "Integrity", "PolicyCitations", "ScopeCoverage", "RowMoveLabels")
        }
        and ", 0 STALE," in log("accepted-Freshness")
        and "13 census file(s); 13 checkable" in log("accepted-Freshness")
        and "negative rc 1" in log("census-negative-final")
        and sorted(re.findall(r"::error::(census-[a-z]+.md) is STALE", log("census-negative-final")))
        == ["census-compass.md", "census-discovery.md"]
    )
    # Do not silently carry local results to different source files or changed test logs.
    manifest = json.loads((lab / "reviewed-inputs.json").read_text())
    problems = []
    package = json.loads((lab / "host1/digests.json").read_text())
    require(
        set(package)
        == {
            "00-prepare.sql",
            "80-replay.sql",
            "90-clean.sql",
            *(f"{i:02}-parts.sql" for i in range(1, 5)),
        },
        "Rehearsal package incomplete",
    )
    for name, digest in package.items():
        pin((lab / "host1" / name).read_bytes(), digest, name)
    for kind, parent in [("source", ROOT), ("evidence", lab), ("baseline", audit)]:
        require(manifest[kind], "Missing " + kind + " pins")
        for rel, digest in manifest[kind].items():
            path = (parent / rel).resolve()
            require(parent in path.parents and path.is_file(), "invalid evidence reference")
            try:
                pin(path.read_bytes(), digest, rel)
            except ValueError as e:
                problems.append(str(e))
    checks["Evidence and source pins"] = not problems
    v2 = [r for r in table if r["V2"] == "1"]

    def count(rr):
        return sum(r["verification_in_scope"] == "1" for r in rr)

    totals = dict(
        requirements=len(table),
        verified=count(table),
        open=len(pending),
        v2=len(v2),
        v2Verified=count(v2),
        localImplementation=sum(i["local_implementation"] == "1" for i in table),
    )
    groups = Counter(r["review_state"] for r in updates)
    snapshot = datetime.now(timezone.utc).isoformat(timespec="seconds")
    result = dict(
        generated=snapshot,
        baseline=BASE,
        inspectedHead=sha,
        release="HOLD",
        counts=totals,
        queue=groups,
        checks=checks,
        discrepancies=problems,
        preflight=controls,
        synthetic=measurement,
        changedDrafts=len(changes),
        changedSQL=moves,
        inventorySnapshot=os.path.relpath(args.inventory.resolve(), out),
        resultsSubmitted=len(args.results),
    )
    lines = [
        "# Rumazi release readiness",
        "",
        "**HOLD** · " + snapshot,
        "",
        f"Verification baseline `{BASE[:10]}` · inspected checkout `{sha[:10]}`",
        "",
        f"**{count(table)}/291 verified in scope ({100 * count(table) / 291:.1f}%)** · {len(pending)} open · V2 {count(v2)}/{len(v2)}. Local implementation covers {totals['localImplementation']}/291 including 171 as a candidate.",
        "",
        "The baseline includes 227 original decisions, three disposable results and the local census. Results submitted by other sessions are grouped by requirement and await review before changing these totals.",
        "",
        "## Evidence to refresh before combining drafts",
        "",
        f"{len(changes)} working file entries differ from the integration snapshot. {len(moves)} are migration or rollback files. Keep draft results separate from the pinned rehearsal.",
        "",
    ]
    for change in moves:
        action = "Updated"
        if change["new"] is None:
            action = "No longer in draft inventory"
        elif change["old"] is None:
            action = "New in draft inventory"
        lines.append(f"- {action} · `{change['branch']}` · `{change['path']}`")
    if changes:
        lines.extend(["", "[All draft differences](Drafts.csv)"])
    lines += ["", "## Recorded checks", "", "| Check | Result |", "| --- | --- |"]
    lines += [f"| {k} | {'Passed' if ok else 'Review required'} |" for k, ok in checks.items()]
    lines += [""]
    if not all(checks.values()):
        lines += ["**Evidence review required.** Do not transfer the recorded checks to this checkout."]
    else:
        total, passed = measurement["primaryRequests"], measurement["forwarded"]
        lines += [
            "- The disposable rehearsal passed 4072 and reached 4399. Rollback and cleanup restored the original empty project. Four tables denied direct client access.",
            "- The 147 migrations use 146 rollback scripts. The 4362 script also handles 4387. Guards refused 4386 and 4392–4394. A verified backup and restore procedure is still required.",
            f"- The synthetic SDK test forwarded {passed:,} healthy requests and refused {total - passed:,} of {total:,} total requests. All {measurement['recovered']} transient failures recovered on retry. These timings measure local client behavior.",
            "- The 29 earlier items received a change impact review. No item was regraded by file proximity.",
        ]

    def link(title, file):
        return f"[{title}](<{os.path.relpath(file, out)}>)"

    lines += [
        "",
        " · ".join(
            [
                link("Disposable comparison", lab / "hosted-review.json"),
                link("Rollback", lab / "logs/host1-80.json"),
                link("Cleanup", lab / "logs/host1-90.json"),
                link("SDK results", lab / "logs/concurrency.json"),
                link("Working file snapshot", args.inventory.resolve()),
            ]
        ),
        "",
        "## Remaining ownership",
        "",
    ]
    lines.extend(f"- {k} · {n}" for k, n in sorted(groups.items()))
    lines.extend(
        [
            "",
            "At handoff, 285 and 303 still need five signed-in suites. 171 needs target and processor evidence. 393 requires a complete common revision, permissions, inventory, hosted CI and owner sign-off. Keep 4383 withheld and the trial fee off. Leave 394 sealed.",
            "",
            "[All 60 open items](Open-60.csv) · [29 reviewed items](Impact-29.csv) · [Machine-readable report](readiness.json)",
        ]
    )
    if problems or controls["errors"]:
        lines += ["", "## Differences", ""] + ["- " + s for s in problems + controls["errors"]]
    out.mkdir(mode=0o700, parents=True)
    (out / "Report.md").write_text("\n".join(lines) + "\n")
    (out / "readiness.json").write_text(json.dumps(result, indent=2) + "\n")
    write_rows(out / "Open-60.csv", updates)
    write_rows(out / "Impact-29.csv", risks)
    if changes:
        write_rows(out / "Drafts.csv", changes)
    print("HOLD", totals, checks, sep="\n")
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
