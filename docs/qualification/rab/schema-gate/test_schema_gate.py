"""Mutation controls for captured contract comparison. Uses only local evidence."""
import copy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import sys

import schema_gate as gate


class GateControls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.snap, cls.receipt = gate.load_bundle(FIXTURE, "local")

    def check_difference(self, edit, expected):
        actual = copy.deepcopy(self.data)
        edit(actual)
        with TemporaryDirectory() as temp:
            report = Path(temp)/"comparison.json"
            with patch.object(gate,"load_bundle",side_effect=[
                    (actual,self.snap,self.receipt),(self.data,self.snap,self.receipt)]):
                self.assertTrue(gate.verify("local",FIXTURE,FIXTURE,report))
            self.assertTrue(any(expected in issue for issue in gate.read(report)["issues"]))

    def test_verified_receipts_for_every_runtime_read(self):
        required, mapping = gate.runtime_contracts()
        self.assertEqual(len(mapping), 76)
        self.assertEqual([k for k,v in mapping.items() if not v],
                         ["rent_buddy_earnings_ledger.platform_fee_basis_points"])
        self.assertEqual(mapping["rab_inventory_requests.terms"], mapping["rab_inventory_requests"])
        receipts = [dict(filename=k, checksum=v) for k, v in required.items()]
        self.assertEqual(gate.runtime_issues(receipts), [])
        for suffix in ([], [receipts[-1], receipts[-1]],
                       [dict(receipts[-1], checksum="backfill")],
                       [dict(receipts[-1], checksum="0"*64)]):
            errors = gate.runtime_issues(receipts[:-1] + suffix)
            self.assertEqual(len(errors), 1)
            self.assertIn(receipts[-1]["filename"], errors[0])

    def test_inventory_sites(self):
        for row in gate.inventory():
            path, number = row["candidate_read_site"].rsplit(":", 1)
            token = row["scan_key"].split(".")[-1].removesuffix("()")
            self.assertIn(token, (gate.API/"src"/path).read_text().splitlines()[int(number)-1], row)

    def test_missing_column(self):
        self.check_difference(lambda data: data["relations"]["public.rab_inventory_batches"]["columns"].pop("terms_digest"),
                              "named prerequisites absent")

    def test_same_name_different_signature(self):
        def edit(data):
            funcs = data["routines"]
            row = funcs.pop("public.rab_cash_search_queue()")
            funcs["public.rab_cash_search_queue(text)"] = row
        self.check_difference(edit,"routines/public.rab_cash_search_queue")

    def test_same_signature_changed_body(self):
        def edit(data):
            data["routines"]["public.rab_cash_search_queue()"]["definition"] += " changed fixture"
        self.check_difference(edit,"routines/public.rab_cash_search_queue()")

    def test_effective_column_grant(self):
        def edit(data):
            col = next(iter(data["relations"]["public.rab_segment_correction_terms"]["columns"].values()))
            col["effective"]["authenticated"] = ["SELECT"]
        self.check_difference(edit,"finance column permission")

    def test_row_security_disabled(self):
        def edit(data):
            data["relations"]["public.rent_buddy_reviews"]["rls"] = False
        self.check_difference(edit,"row security missing")

    def test_new_exposed_view(self):
        def edit(data):
            data["relations"]["public.extra_fixture_view"] = {"kind":"v"}
        self.check_difference(edit,"relations/public.extra_fixture_view")

    def test_local_bundle_cannot_be_production(self):
        with self.assertRaisesRegex(ValueError,"environment"):
            gate.load_bundle(FIXTURE,"production")

    def test_missing_owner_provenance(self):
        with self.assertRaisesRegex(ValueError,"authorized owner"):
            gate.verify("production",FIXTURE,FIXTURE,Path("unused"))

    def test_tampered_catalog(self):
        with TemporaryDirectory() as temp:
            folder=Path(temp)
            for name in ("snapshot.json","receipt.json"):
                (folder/name).write_bytes((FIXTURE/name).read_bytes())
            (folder/"catalog.json").write_text("{}")
            with self.assertRaisesRegex(ValueError,"changed capture file"):
                gate.load_bundle(folder,"local")

    def test_candidate_revision_change(self):
        with patch.object(gate,"candidate",return_value={"revision":"alternate"}):
            with self.assertRaisesRegex(ValueError,"wrong candidate"):
                gate.load_bundle(FIXTURE,"local")


if __name__ == "__main__":
    FIXTURE=Path(sys.argv.pop(1))
    unittest.main()
