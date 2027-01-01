"""Synthetic identities only. This test never contacts Apple or opens a real profile."""
import datetime as dt
from email.message import Message
import io
import json
import unittest
import signed_links as links


class Response(io.BytesIO):
    def __init__(self, data, status=200, mime="application/json"):
        super().__init__(data)
        self.status = status
        self.headers = Message()
        self.headers["Content-Type"] = mime


class Association(unittest.TestCase):
    def setUp(self):
        self.expo = json.loads(links.APP.read_text())["expo"]
        self.now = dt.datetime(2027, 1, 1)
        self.info = {"CFBundleIdentifier": links.BUNDLE}
        self.signed = {"application-identifier": "SYNTHETIC1." + links.BUNDLE,
                       "com.apple.developer.team-identifier": "OTHERTEAM1",
                       links.CAPABILITY: [links.SERVICE]}
        self.profile = {"Entitlements": {**self.signed, links.CAPABILITY: "*"},
                        "ApplicationIdentifierPrefix": ["SYNTHETIC1"], "TeamIdentifier": ["OTHERTEAM1"],
                        "DeveloperCertificates": [b"fixture"], "CreationDate": dt.datetime(2026, 1, 1),
                        "ExpirationDate": dt.datetime(2028, 1, 1)}

    def check(self):
        return links.inspect(self.info, self.signed, self.profile, b"fixture", self.now, self.expo)

    def test_signed_prefix_is_independent_of_team(self):
        expected = self.check()
        detail, = expected["applinks"]["details"]
        self.assertEqual(detail["appID"], self.signed["application-identifier"])
        self.assertIn("/stamp/*", detail["paths"])
        self.assertEqual(len(detail["paths"]), 16)
        links.verify_response(Response(json.dumps(expected).encode()), expected)

    def test_expired(self):
        self.profile["ExpirationDate"] = self.now
        self.assertRaises(ValueError, self.check)

    def test_future(self):
        self.profile["CreationDate"] = self.now + dt.timedelta(seconds=1)
        self.assertRaises(ValueError, self.check)

    def test_entitlement(self):
        for value in [None, [], ["*"], [links.SERVICE + "?mode=developer"], ["applinks:other.test"]]:
            self.signed[links.CAPABILITY] = value
            self.assertRaises(ValueError, self.check)

    def test_permission(self):
        self.profile["Entitlements"].pop(links.CAPABILITY)
        self.assertRaises(ValueError, self.check)

    def test_team(self):
        self.profile["TeamIdentifier"] = ["SYNTHETIC1"]
        self.assertRaises(ValueError, self.check)

    def test_leaf(self):
        self.profile["DeveloperCertificates"] = [b"other"]
        self.assertRaises(ValueError, self.check)

    def test_id(self):
        self.profile["Entitlements"]["application-identifier"] = "SYNTHETIC1.*"
        self.assertRaises(ValueError, self.check)

    def test_bundle(self):
        self.info["CFBundleIdentifier"] += ".dev"
        self.assertRaises(ValueError, self.check)

    def test_path_drift(self):
        expected = self.check()
        actual = self.check()
        actual["applinks"]["details"][0]["paths"].remove("/stamp/*")
        self.assertRaises(ValueError, links.verify_response, Response(json.dumps(actual).encode()), expected)

    def test_wrong_association(self):
        expected = self.check()
        actual = self.check()
        actual["applinks"]["details"][0]["appID"] = "OTHERTEAM1." + links.BUNDLE
        self.assertRaises(ValueError, links.verify_response, Response(json.dumps(actual).encode()), expected)

    def test_transport(self):
        expected = self.check()
        data = json.dumps(expected).encode()
        for response in [Response(data, 503), Response(data, 302), Response(data, mime="text/html"),
                         Response(b"Invalid"), Response(data + b" " * 131072)]:
            self.assertRaises(ValueError, links.verify_response, response, expected)
        self.assertRaises(ValueError, links.Direct().redirect_request, None)


if __name__ == "__main__":
    unittest.main()
