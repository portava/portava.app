"""Offline regression checks. Never run the generated SQL or read other worktrees."""

import csv
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import pack
import preflight as pf
from readiness import BASE, claims, measure, write_rows


class PlanTests(unittest.TestCase):
    def test_baseline(self):
        result = pf.inspect()
        self.assertEqual(result["errors"], [])
        self.assertEqual((result["forward"], result["reverse"]), (162, 161))
        self.assertEqual(result["approved_forward"], 160)
        self.assertEqual(result["qualification_only"], ["4466", "4505"])
        self.assertEqual(result["paired"], ["4362", "4387"])
        self.assertEqual(result["refused"], ["4386", "4392", "4393", "4394"])
        self.assertEqual([v.split(".")[0] for v in result["restore_versions"]], ["16", "17"])
        self.assertTrue(result["release_hold"] and result["requires_backup"])

    def test_qualification_does_not_approve_an_edited_list(self):
        name = "dec29-local-4501.csv"
        changed = (pf.ROOT / pf.CROSS / name).read_bytes().replace(b"4492_rab", b"4493_rab")
        self.assertNotEqual(pf.sha256(changed).hexdigest(), pf.QUALIFICATION_PIN)

        def read(p):
            return changed if p.name == name else (pf.ROOT / p).read_bytes()

        with patch.object(pf, "QUALIFICATION_PIN", pf.sha256(changed).hexdigest()):
            with self.assertRaisesRegex(ValueError, "approved file list differs"):
                pf.inspect(read=read)

    def test_144_files_retain_prior_inputs_and_only_add_4485(self):
        name = "dec29-with-4485.csv"
        original = (pf.ROOT / pf.CROSS / name).read_bytes()
        for changed in (original.replace(b"4492_rab", b"4493_rab"), original.replace(b"4485_rab", b"4486_rab"),
                        original.replace(b"not read", b"0", 1)):
            self.assertNotEqual(original, changed)

            def read(path):
                return changed if path.name == name else (pf.ROOT / path).read_bytes()

            digest = pf.sha256(changed).hexdigest()
            with patch.object(pf, "PRIOR_144_PIN", digest):
                with self.assertRaisesRegex(ValueError, "approved rows changed"):
                    pf.inspect(read=read)

    def test_approval_does_not_change_the_qualification_pin(self):
        name = "jan01-local-4505.csv"
        changed = (pf.ROOT / pf.CROSS / name).read_bytes().replace(b"4485_rab", b"4486_rab")

        def read(path):
            return changed if path.name == name else (pf.ROOT / path).read_bytes()

        with patch.object(pf, "APPROVED_PIN", pf.sha256(changed).hexdigest()):
            with self.assertRaisesRegex(ValueError, "approved file list differs"):
                pf.inspect(read=read)
        with self.assertRaisesRegex(ValueError, "qualification plan differs"):
            pf.inspect(read=read)

    def test_the_local_list_cannot_stand_in_for_the_approved_one(self):
        local = (pf.ROOT / pf.CROSS / "jan01-local-4505.csv").read_bytes()

        def read(path):
            return local if path.name == "dec29-local-4501.csv" else (pf.ROOT / path).read_bytes()

        with self.assertRaisesRegex(ValueError, "approved file list differs"):
            pf.inspect(read=read)
        with patch.object(pf, "APPROVED_PIN", pf.QUALIFICATION_PIN):
            with self.assertRaisesRegex(ValueError, "approved file count"):
                pf.inspect(read=read)

    def test_the_local_list_may_add_only_the_two_named_files(self):
        name = "jan01-local-4505.csv"
        original = (pf.ROOT / pf.CROSS / name).read_bytes()
        for changed in (original.replace(b",4505_safe", b",4506_safe"), original.replace(b",4501_location", b",4502_location")):
            self.assertNotEqual(original, changed)

            def read(path):
                return changed if path.name == name else (pf.ROOT / path).read_bytes()

            with patch.object(pf, "QUALIFICATION_PIN", pf.sha256(changed).hexdigest()):
                with self.assertRaisesRegex(ValueError, "approved rows changed"):
                    pf.inspect(read=read)

    def test_151_files_preserve_prior_rows_and_add_only_stamp_and_discovery(self):
        name = "dec29-through-4496.csv"
        original = (pf.ROOT / pf.CROSS / name).read_bytes()
        for changed in (original.replace(b"4485_rab", b"4486_rab"), original.replace(b"4494_coalesce", b"4468_coalesce")):
            def read(path):
                return changed if path.name == name else (pf.ROOT / path).read_bytes()
            digest = pf.sha256(changed).hexdigest()
            with patch.object(pf, "PRIOR_151_PIN", digest):
                with self.assertRaisesRegex(ValueError, "approved rows changed"):
                    pf.inspect(read=read)

    def test_additions_since_151_and_their_rollback_digests(self):
        result = pf.inspect()
        self.assertEqual(result["local_candidate"], 162)
        self.assertEqual(result["unapproved_files"], ["4466_discovery_osm_catalog.sql", "4505_safe_return_cancel_deadline.sql"])
        self.assertEqual(len(result["added_since_151"]), 11)
        with (pf.ROOT / pf.CROSS / "jan01-local-4505.csv").open() as f:
            rows = [r for r in csv.DictReader(f) if r["migration"] in result["added_since_151"]]
        self.assertEqual(len(rows), 11)
        for r in rows:
            for target in (pf.MIG / r["migration"], pf.UNDO / r["rollback_file"]):
                def read(path):
                    return (pf.ROOT / path).read_bytes() + (b"-- changed" if path == target else b"")
                with self.subTest(path=target):
                    self.assertEqual(len(pf.inspect(read=read)["errors"]), 1)

    def test_changed_file(self):
        with (pf.ROOT / pf.CROSS / "dec29-through-4496.csv").open() as f:
            rows = list(csv.DictReader(f))
        samples = rows[:1] + [r for r in rows if r["migration"][:4] in [*pf.ADDITIONS, "4485", *pf.STAMPS_AND_DISCOVERY]]
        self.assertEqual(len(samples), 16)
        paths = [pf.MIG / r["migration"] for r in samples] + [pf.UNDO / r["rollback_file"] for r in samples]
        for path in paths:
            with self.subTest(path=path):

                def read(p):
                    return (pf.ROOT / p).read_bytes() + (b"-- changed" if p == path else b"")

                errors = pf.inspect(read=read)["errors"]
                self.assertEqual(len(errors), 1)
                self.assertIn(str(path), errors[0])

    def test_pre_4471_unprotected_trip_leave_rollback_is_rejected(self):
        path = pf.UNDO / "2026-12-27-4440-trip-leave-rollback.sql"
        original = (pf.ROOT / path).read_bytes()
        # Model removal of the dependency check while the reviewed plan stays fixed.
        changed = b"".join(
            line for line in original.splitlines(keepends=True)
            if b"Roll back 4471 before 4440" not in line
        )
        self.assertNotEqual(original, changed)

        def read(p):
            return changed if p == path else (pf.ROOT / p).read_bytes()

        self.assertEqual(pf.inspect(read=read)["errors"], [f"{path} differs from the reviewed record"])

    def test_changed_plan(self):
        for name in (
            "rollback.sha256",
            "dec28-through-4484.csv",
            "dec28-through-4484-rehearsal.jsonl",
            "dec29-through-4492.csv",
            "dec29-rollback-4492.sha256",
            "dec29-through-4492-rehearsal.jsonl",
            "dec29-with-4485.csv",
            "dec29-rollback-with-4485.sha256",
            "dec29-with-4485-rehearsal.jsonl",
            "dec29-through-4496.csv",
            "dec29-rollback-4496.sha256",
            "dec29-through-4496-rehearsal.jsonl",
            "dec29-local-4501.csv",
            "dec29-controls-4501.json",
            "dec29-rollback-4501.sha256",
            "jan01-local-4505.csv",
            "jan01-controls-4505.json",
            "jan01-rollback-4505.sha256",
            "SHARED_PREFIXES.json",
            "ORDER_OVERRIDES.json",
        ):
            with self.subTest(name=name):

                def read(p):
                    return (pf.ROOT / p).read_bytes() + (b" " if p.name == name else b"")

                with self.assertRaisesRegex(ValueError, "differs from the reviewed record"):
                    pf.inspect(read=read)

    def test_unplanned_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for directory in [pf.MIG, pf.UNDO]:
                (root / directory).mkdir(parents=True)
            (root / pf.MIG / "4075_extra.sql").touch()
            (root / pf.UNDO / "2026-12-28-4387-other-rollback.sql").touch()
            result = pf.inspect(root=root, read=lambda p: (pf.ROOT / p).read_bytes())
            messages = "\n".join(result["errors"])
            self.assertIn("collision", messages)
            self.assertIn("unreviewed rollback candidate", messages)
            self.assertEqual(messages.count("inventory changed"), 2)

    def test_pack_rejects_new_content(self):
        with self.assertRaisesRegex(ValueError, "unreviewed chain"):
            pack.build("new content", "0123456789abcdef")

    def test_pack_and_rollback(self):
        raw = subprocess.check_output(
            [
                "node",
                "--import",
                "./artifacts/api-server/node_modules/tsx/dist/esm/index.mjs",
                str(pf.HERE / "chain.mjs"),
            ],
            cwd=pf.ROOT,
            text=True,
        )
        with self.assertRaisesRegex(ValueError, "identifier"):
            pack.build(raw, "invalid namespace")
        files = pack.build(raw, "0123456789abcdef")
        self.assertEqual(len(files), 7)
        for script in files.values():
            self.assertLess(len(script.encode()), 3_000_000)
            self.assertTrue(script.startswith(pack.EMPTY))
        replay = files["80-replay.sql"]
        self.assertEqual(re.findall(r"(?im)^\s*(ROLLBACK|COMMIT)\s*;", replay), ["ROLLBACK"])
        self.assertLess(replay.index("incomplete or changed parts"), replay.index("ALTER SCHEMA public"))
        self.assertNotIn("-- 4383_", raw)
        self.assertIn("-- 4399_", raw)
        cleanup = files["90-clean.sql"]
        self.assertNotIn("CASCADE", cleanup)
        self.assertEqual(cleanup.count(" RESTRICT;"), 3)


class ReportTests(unittest.TestCase):
    current = "1" * 40
    verified = dict(
        item="285",
        result="Verified",
        assignee="Tester",
        environment_or_build="fixture",
        tested_sha=current,
        checked_at="2026-12-28",
        evidence_link="log.txt",
        open_condition="",
    )

    def records(self, *changes):
        return claims([dict(self.verified, **edit) for edit in changes], {285}, self.current)

    def test_repeat_submission(self):
        self.assertEqual(self.records({}, {}, {"assignee": "Second"}), {285: "Review evidence"})
        self.assertEqual(self.records({"result": "Pending review"}), {})

    def test_revisions(self):
        self.assertEqual(self.records({"tested_sha": BASE})[285], "Review baseline evidence")
        self.assertEqual(self.records({"tested_sha": BASE}, {})[285], "Compare tested revisions")
        for edit in [
            {"tested_sha": "unrelated"},
            {"open_condition": "needs hosted check"},
            {"checked_at": ""},
            {"evidence_link": ""},
        ]:
            self.assertEqual(self.records(edit)[285], "Incomplete or different revision")

    def test_conflict(self):
        for status in ("Blocked", "Failed", "In progress elsewhere"):
            self.assertEqual(self.records({}, {"result": status})[285], "Resolve conflicting reports")

    def test_scope(self):
        for edit in [{"item": "369"}, {"result": "accepted"}, {"baseline_revision": "other"}]:
            with self.assertRaises(ValueError):
                self.records(edit)

    def test_benchmark_shape(self):
        fixture = dict(
            summary=[dict(mode="ok", requests=5, probes=1, statuses=[200], elapsedMs=9, forwarded=5)]
            * 31,
            faults=[],
            isolatedMismatchCases=10,
        )
        self.assertFalse(measure(fixture)[0])

    def test_inventory_and_csv(self):
        with tempfile.TemporaryDirectory() as temp:
            a, b = Path(temp) / "a", Path(temp) / "b"
            record = dict(branch="draft", file="db/rollback/x.sql", content="123", note=" =1+2")
            write_rows(a, [record])
            self.assertIn("' =1+2", a.read_text())
            write_rows(b, [dict(record, content="456")])
            self.assertEqual(pf.changed_drafts(a, b)[0]["kind"], "rollback")
            write_rows(b, [record, record])
            with self.assertRaises(ValueError):
                pf.changed_drafts(a, b)


if __name__ == "__main__":
    unittest.main()
