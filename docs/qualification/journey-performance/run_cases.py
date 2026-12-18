#!/usr/bin/env python3
"""Extra fixtures for both versions: bookmark badges, ten-result Buddy list, Discovery cold/warm
and page boundaries, and delayed-acknowledgement controls for booking and payer approval.

Each case = a frozen test header (mocks/fixtures copied from the frozen workload's suite) + a
bench part. Generated files go into one work tree, run once, and are always deleted.

usage: run_cases.py --lab LAB --version current --group plain|probe --round 1 --samples 14 --out FILE --log-dir DIR
"""
from __future__ import annotations
import argparse, json, os, subprocess, sys, time
from pathlib import Path

BENCH = Path(__file__).resolve().parent
CASES = {
    # name: (group, target, header source (frozen tree), header cut marker or None)
    'badges': ('plain', 'src/services/__tests__/zz-journeyperf-badges.test.ts', None, None),
    'search10': ('plain', 'app/(rent-a-buddy)/__tests__/zz-journeyperf-search10.component.test.tsx',
                 'app/(rent-a-buddy)/__tests__/searchScreen.checkoutRouting.component.test.tsx', "describe('search.tsx"),
    'discoveryPages': ('probe', 'src/components/discovery/__tests__/zz-journeyperf-discoveryPages.component.test.tsx',
                       'src/components/discovery/__tests__/DiscoveryCategoryTab.pullToRefresh.component.test.tsx',
                       "describe('DiscoveryCategoryTab"),
    'bookingControl': ('probe', 'app/(rent-a-buddy)/__tests__/zz-journeyperf-bookingControl.component.test.tsx',
                       'app/(rent-a-buddy)/__tests__/checkout.ageRefusal.component.test.tsx', "describe('checkout package price review'"),
    'tripsOwned': ('owned', 'app/trip/__tests__/zz-journeyperf-tripsOwned.component.test.tsx',
                   'app/trip/__tests__/TripDetail.readinessRefresh.component.test.tsx', "describe('Trip return after an invite'"),
    'payerControl': ('probe', 'src/features/trips/planning/__tests__/zz-journeyperf-payerControl.component.test.tsx',
                     'src/features/trips/planning/__tests__/WholeTrailReviews.component.test.tsx', "it('sends only the chosen scope"),
}


def build(name: str, frozen: Path) -> str:
    _, _, header_src, cut = CASES[name]
    header = ''
    if header_src:
        text = (frozen / header_src).read_text()
        if cut not in text:
            raise ValueError(f'{name}: cut marker missing')
        header = text.split(cut)[0]
    part = (BENCH / 'cases' / f'{name}.part').read_text()
    common = (BENCH / 'cases' / 'common.part').read_text()
    return header + '\n' + part.replace('//@@COMMON@@', common)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--lab', required=True, type=Path)
    ap.add_argument('--version', required=True, choices=['historical', 'current'])
    ap.add_argument('--group', required=True, choices=['plain', 'probe', 'owned'])
    ap.add_argument('--cases', default='')
    ap.add_argument('--round', type=int, required=True)
    ap.add_argument('--samples', type=int, default=14)
    ap.add_argument('--delay-ms', type=int, default=250)
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--log-dir', required=True, type=Path)
    ap.add_argument('--qos', default='utility')
    a = ap.parse_args()
    lab = a.lab.resolve(); out = a.out.resolve(); logs = a.log_dir.resolve()
    tree = lab / 'work' / a.version / 'travel-buddy-standalone'
    frozen = lab / 'snapshots' / 'current' / 'travel-buddy-standalone'
    tmp = lab / 'tmp' / a.version; cache = lab / 'tmp' / f'jest-cache-{a.version}'
    for d in (tmp, cache, out.parent, logs):
        d.mkdir(parents=True, exist_ok=True)
    names = [n for n in (a.cases.split(',') if a.cases else CASES) if CASES[n][0] == a.group]
    meta = {'version': a.version, 'round': a.round, 'group': a.group,
            'revision': next(p for p in (lab / 'snapshots' / a.version / 'REVISION', lab / 'work' / a.version / 'REVISION') if p.exists()).read_text().strip()}
    tag = f'cases-{a.group}-{a.version}-r{a.round:02d}'
    generated = []
    try:
        for n in names:
            target = tree / CASES[n][1]
            if target.exists():
                raise FileExistsError(target)
            target.write_text(build(n, frozen))
            generated.append(target)
        if not generated:
            raise SystemExit('no case matched; refusing to run Jest without explicit test paths')
        cmd = ['taskpolicy', '-c', a.qos, './node_modules/.bin/jest', '--watchman=false', '--runInBand', '--forceExit',
               '--cacheDirectory', str(cache), '--json', '--outputFile', str(logs / f'{tag}.jest.json'), '-t', 'journeyperf',
               '--runTestsByPath', *map(str, generated)]
        if a.group in ('probe', 'owned'):
            cmd[4:4] = ['--config', str(BENCH / 'jest' / 'jest.probe.config.js')]
        env = {**os.environ, 'TMPDIR': str(tmp), 'EVENT_MENU_RANKING_MODE': 'shadow', 'JOURNEY_APP_ROOT': str(tree),
               'JOURNEY_PERF_OUT': str(out), 'JOURNEY_META': json.dumps(meta), 'JOURNEY_SAMPLES': str(a.samples),
               'JOURNEY_FIXTURE_DELAY_MS': str(a.delay_ms), 'CI': 'true', 'TZ': 'UTC'}
        started = time.time()
        with (logs / f'{tag}.log').open('w') as log:
            log.write('$ ' + ' '.join(cmd) + '\n'); log.flush()
            r = subprocess.run(cmd, cwd=tree, env=env, stdout=log, stderr=subprocess.STDOUT)
        (logs / f'{tag}.exit').write_text(f'{r.returncode} {time.time() - started:.1f}s\n')
        return r.returncode
    finally:
        for p in generated:
            p.unlink(missing_ok=True)


if __name__ == '__main__':
    sys.exit(main())
