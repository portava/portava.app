#!/usr/bin/env python3
"""Static import closure of each journey's screen under its frozen test (mocked modules excluded),
and which files on that path differ between the two snapshots.

Approximation: follows static imports, export-from and literal require() (including lazy requires),
resolves relative paths and the '@/' alias with .ts/.tsx/.js/.jsx and index files. node_modules excluded.
usage: closure.py LAB  -> LAB/out/summary/closure.json
"""
from __future__ import annotations
import hashlib, json, re, sys
from pathlib import Path

IMPORT_RE = re.compile(r"""(?:import\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?|export\s+(?:type\s+)?[^'";]*?\s+from\s+|require\(\s*|jest\.requireActual\(\s*|import\(\s*)['"]([^'"]+)['"]""")
TYPE_ONLY_RE = re.compile(r"""^\s*(?:import|export)\s+type\s""")
EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js']

SCREENS = {
    'Discovery': ('src/components/discovery/DiscoveryCategoryTab.tsx', 'src/components/discovery/__tests__/DiscoveryCategoryTab.pullToRefresh.component.test.tsx'),
    'Buddy search': ('app/(rent-a-buddy)/search.tsx', 'app/(rent-a-buddy)/__tests__/searchScreen.checkoutRouting.component.test.tsx'),
    'Trail details': ('src/features/discovery/trails/TrailDetailView.tsx', 'src/features/discovery/trails/__tests__/TrailLoading.component.test.tsx'),
    'Trips': ('app/trip/[id].tsx', 'app/trip/__tests__/TripDetail.readinessRefresh.component.test.tsx'),
    'Booking': ('app/(rent-a-buddy)/checkout.tsx', 'app/(rent-a-buddy)/__tests__/checkout.ageRefusal.component.test.tsx'),
    'Payer approval': ('src/features/trips/planning/WholeTrailReviews.tsx', 'src/features/trips/planning/__tests__/WholeTrailReviews.component.test.tsx'),
}


def resolve(root: Path, frm: Path, spec: str) -> Path | None:
    if spec.startswith('@/'):
        base = root / spec[2:]
    elif spec.startswith('.'):
        base = (frm.parent / spec)
    else:
        return None
    for ext in EXTS:
        p = Path(str(base) + ext)
        if p.is_file():
            return p.resolve()
    return None


def mocked(root: Path, test: Path) -> set[Path]:
    out = set()
    for spec in re.findall(r"jest\.mock\(\s*['\"]([^'\"]+)['\"]", test.read_text()):
        p = resolve(root, test, spec)
        if p:
            out.add(p)
    return out


def closure(root: Path, entry: Path, skip: set[Path]) -> set[Path]:
    seen, stack = set(), [entry.resolve()]
    while stack:
        f = stack.pop()
        if f in seen or f in skip:
            continue
        seen.add(f)
        for line in f.read_text(errors='replace').splitlines():
            if TYPE_ONLY_RE.match(line):
                continue
            for spec in IMPORT_RE.findall(line):
                p = resolve(root, f, spec)
                if p and p not in seen:
                    stack.append(p)
    return seen


def sha(p: Path) -> str | None:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None


def main():
    lab = Path(sys.argv[1]).resolve()
    snap = {v: lab / 'snapshots' / v / 'travel-buddy-standalone' for v in ('historical', 'current')}
    frozen = snap['current']
    report = {}
    for name, (screen, test) in SCREENS.items():
        per = {}
        for v, root in snap.items():
            # the frozen (current) test's mocks apply to both versions: resolve in the frozen tree, map by relative path
            skip = {root.resolve() / p.relative_to(frozen.resolve()) for p in mocked(frozen, frozen / test)}
            files = closure(root, root / screen, {p.resolve() for p in skip})
            per[v] = {str(p.relative_to(root.resolve())) for p in files}
        union = sorted(per['historical'] | per['current'])
        changed, added, removed = [], [], []
        for rel in union:
            h, c = sha(snap['historical'] / rel), sha(snap['current'] / rel)
            if rel not in per['historical']:
                added.append(rel)
            elif rel not in per['current']:
                removed.append(rel)
            elif h != c:
                changed.append(rel)
        report[name] = {'files': {v: len(per[v]) for v in per}, 'changed': changed, 'addedToPath': added, 'removedFromPath': removed}
        print(f"{name:15s} files H {len(per['historical'])} C {len(per['current'])}  changed {len(changed)}  added {len(added)}  removed {len(removed)}")
        for rel in changed + ['+ ' + a for a in added] + ['- ' + r for r in removed]:
            print('    ', rel)
    out = lab / 'out' / 'summary'
    out.mkdir(parents=True, exist_ok=True)
    (out / 'closure.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
