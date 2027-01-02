"""Offline sign-off for a profile-bearing iOS archive, with optional public AASA checks."""
import argparse
import datetime as dt
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import urllib.request

DOMAIN = "rumazi.com"
BUNDLE = "com.passporttravelbuddy.app"
APP = Path(__file__).resolve().parents[3] / "travel-buddy-standalone/app.json"
CAPABILITY = "com.apple.developer.associated-domains"
SERVICE = "applinks:" + DOMAIN
SOURCES = {
    "origin": "https://rumazi.com/.well-known/apple-app-site-association",
    "Apple CDN": "https://app-site-association.cdn-apple.com/a/v1/rumazi.com",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def path_policy(expo):
    ios = expo["ios"]
    require(ios["bundleIdentifier"] == BUNDLE and SERVICE in ios["associatedDomains"],
            "release configuration is missing the iOS bundle or associated domain")
    verified, = [f for f in expo["android"]["intentFilters"] if f.get("autoVerify")]
    data = verified["data"]
    require(any(d.get("host") == DOMAIN and d.get("scheme") == "https" for d in data),
            "unverified release host")
    paths = [entry["path"] for entry in data if entry.get("path")]
    paths += [entry["pathPrefix"] + "*" for entry in data if "pathPrefix" in entry]
    require({"/", "/update-password", "/stamp/*", "/u/*", "/invite/*"} <= set(paths)
            and all(p.startswith("/") and p != "/*" for p in paths), "invalid link policy")
    return paths


def inspect(info, signed, profile, leaf, now, expo):
    """Check a signed archive before reporting the prefix. Never substitute the team ID."""
    require(info["CFBundleIdentifier"] == BUNDLE, "wrong bundle")
    identity = signed["application-identifier"]
    prefix, _, bundle = identity.partition(".")
    require(re.fullmatch("[A-Z0-9]{10}", prefix) and bundle == BUNDLE, "wrong signed App ID")
    allowed = profile["Entitlements"]
    require(allowed["application-identifier"] == identity and prefix in profile["ApplicationIdentifierPrefix"],
            "profile does not allow this exact App ID")
    team = signed["com.apple.developer.team-identifier"]
    require(team in profile["TeamIdentifier"] and team == allowed["com.apple.developer.team-identifier"],
            "signing team mismatch")
    require(leaf and leaf in profile["DeveloperCertificates"], "profile does not include the app signer")
    require(profile["CreationDate"] <= now < profile["ExpirationDate"], "expired or future profile")
    domains = signed.get(CAPABILITY)
    require(isinstance(domains, list) and SERVICE in domains, "missing signed production domain")
    grants = allowed.get(CAPABILITY)
    require(grants == "*" or isinstance(grants, list) and (SERVICE in grants or "*" in grants),
            "profile lacks Associated Domains")
    return {"applinks": {"apps": [], "details": [{"appID": identity, "paths": path_policy(expo)}]}}


def archive(app):
    app = app.resolve(strict=True)
    require(app.suffix == ".app" and app.is_dir(), "supply the signed .app from the archive")
    def run(*argv, cwd=None):
        return subprocess.run(argv, check=True, capture_output=True, cwd=cwd, timeout=45).stdout
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", "-R=anchor apple generic", str(app))
    signed = plistlib.loads(run("/usr/bin/codesign", "--display", "--entitlements", "-",
                                "--xml", str(app)))
    with tempfile.TemporaryDirectory() as folder:
        run("/usr/bin/codesign", "--display", "--extract-certificates", str(app), cwd=folder)
        leaf = (Path(folder) / "codesign0").read_bytes()
    profile = plistlib.loads(run("/usr/bin/security", "cms", "-D", "-i",
                                 str(app / "embedded.mobileprovision")))
    return inspect(plistlib.loads((app / "Info.plist").read_bytes()), signed, profile, leaf,
                   dt.datetime.now(dt.timezone.utc).replace(tzinfo=None), json.loads(APP.read_text())["expo"])


class Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("association endpoint redirected")


def verify_response(response, expected):
    require(response.status == 200 and response.headers.get_content_type() == "application/json",
            "expected HTTP 200 and application/json")
    data = response.read(131073)
    require(len(data) <= 131072, "oversized association file")
    require(json.loads(data) == expected, "App ID or link policy differs from this build")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("app", type=Path)
    cli.add_argument("--check-public", action="store_true", help="GET the public origin and Apple CDN")
    args = cli.parse_args()
    try:
        expected = archive(args.app)
        if args.check_public:
            opener = urllib.request.build_opener(Direct())
            for label, url in SOURCES.items():
                print("Checking " + label, file=sys.stderr)
                with opener.open(url, timeout=15) as response:
                    verify_response(response, expected)
        print(json.dumps({"appID": expected["applinks"]["details"][0]["appID"],
                          "public": "matched" if args.check_public else "unchecked",
                          "device_delivery": "unverified"}))
    except (OSError, ValueError, TypeError, AttributeError, KeyError, plistlib.InvalidFileException,
            subprocess.SubprocessError) as error:
        print("Blocked. " + (str(error) if type(error) is ValueError else type(error).__name__),
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
