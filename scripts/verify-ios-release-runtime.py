"""Verify device runtime slices in a signed React Native Release using the installed pod archives."""
import argparse
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


def arm64_uuid(binary):
    output = subprocess.check_output(["xcrun", "dwarfdump", "--uuid", binary], text=True)
    ids = re.findall(r"UUID: ([0-9A-Fa-f-]+) \(arm64\)", output)
    if len(ids) != 1:
        raise ValueError(f"Expected one arm64 slice in {binary}")
    return ids[0].upper()


def archive_uuid(archive, framework):
    suffix = f"/ios-arm64/{framework}.framework/{framework}"
    with tarfile.open(archive, "r:gz") as package:
        matches = [m for m in package if m.isfile() and ("/" + m.name).endswith(suffix)]
        if len(matches) != 1:
            raise ValueError(f"Expected one {framework} device binary in {archive.name}")
        with package.extractfile(matches[0]) as source, tempfile.NamedTemporaryFile() as binary:
            shutil.copyfileobj(source, binary)
            binary.flush()
            return arm64_uuid(binary.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="Built Portava.app for iphoneos")
    parser.add_argument("pods", type=Path, help="Pods directory from this build")
    parser.add_argument("version", help="React Native version from this build's lockfile")
    args = parser.parse_args()
    for framework, folder, prefix in (
        ("hermes", "hermes-engine-artifacts", "hermes-ios"),
        ("React", "ReactNativeCore-artifacts", "reactnative-core"),
        ("ReactNativeDependencies", "ReactNativeDependencies-artifacts", "reactnative-dependencies"),
    ):
        archive = args.pods / folder / f"{prefix}-{args.version}-release.tar.gz"
        expected = archive_uuid(archive, framework)
        actual = arm64_uuid(args.app / "Frameworks" / f"{framework}.framework" / framework)
        if actual != expected:
            raise SystemExit(f"FAIL {framework}: packaged {actual}, Release archive {expected}")
        print(f"PASS {framework} {actual}")


if __name__ == "__main__":
    main()
