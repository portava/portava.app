#!/usr/bin/env python3
"""Six-journey screen profiler (parameterised successor of performance-4140/profile-local-screens.py).

Writes generated copies of the six journey tests into ONE private work tree
(never a snapshot, never the shared checkout), runs Jest once at low priority
with a private cache and temp directory, then deletes the generated files.

Modes
  plain  the original Dec 12 method: performance.now() from the same start
         marker to the same end marker, plus CPU time and load average.
  probe  plain + React commit log (Profiler), first commit at which each stop
         condition became true, owner-call issue/settle times and duplicates.

Suites
  native  each tree's own test file (what the Dec 12 driver did)
  frozen  the test file from the frozen workload directory for both versions

Usage
  profile_screens.py --lab LAB --version current --mode plain --suite native \
      --round 1 --samples 8 --out LAB/out/raw/plain-native.ndjson
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

# name, test path, test title prefix, start marker, end marker, owner-count expr, ready condition
CASES = [
    ('Discovery', 'src/components/discovery/__tests__/DiscoveryCategoryTab.pullToRefresh.component.test.tsx',
     'calls getDiscoveryPlaces again', 'await render(', "const scroll = await screen.findByTestId('main-scroll');",
     'mockGetDiscoveryPlaces.mock.calls.length', 'first results list, before refresh'),
    ('Buddy search', 'app/(rent-a-buddy)/__tests__/searchScreen.checkoutRouting.component.test.tsx',
     'ProfileCard in results', 'await render(', 'expect(capturedOnPress).toBeDefined();',
     'searchBuddies.mock.calls.length', 'first actionable profile'),
    ('Trail details', 'src/features/discovery/trails/__tests__/TrailLoading.component.test.tsx',
     'shows Trail identity', 'await render(', "await waitFor(() => screen.getByText('Trail a'));",
     'null', 'visible title with three section reads still pending'),
    ('Trips', 'app/trip/__tests__/TripDetail.readinessRefresh.component.test.tsx',
     'calls fetchTripReadiness with refresh=false', 'await render(',
     "expect(mockFetchTripReadiness).toHaveBeenCalledWith('trip-abc', false);\n    });",
     'mockFetchTripReadiness.mock.calls.length', 'trip screen mounted and readiness requested'),
    ('Booking', 'app/(rent-a-buddy)/__tests__/checkout.ageRefusal.component.test.tsx',
     'a VERIFIED MINOR', 'await fillAndBook();',
     "await waitFor(() => expect(screen.getByTestId('booking-ineligible-banner')).toBeTruthy());",
     '(createBooking as jest.Mock).mock.calls.length',
     'mount, complete booking form, submit and display owner refusal'),
    ('Payer approval', 'src/features/trips/planning/__tests__/WholeTrailReviews.component.test.tsx',
     'shows a sponsor only', 'await open();',
     "await waitFor(()=>expect(screen.getByText('Your proposed total USD 0.80')).toBeTruthy());",
     'call.mock.calls.length',
     'open review, submit payer decision, display current terms after conflict'),
]

# Probe-only: stop conditions evaluated at every React commit, and owner mocks to time.
PROBES = {
    'Discovery': {
        'conditions': "{ firstList: () => __q().queryByTestId('main-scroll') !== null }",
        'watch': "__journeyPerf.watch('discovery#getDiscoveryPlaces', mockGetDiscoveryPlaces);"
                 "__journeyPerf.watch('discovery#getCachedDiscoveryPlaces', mockGetCachedDiscoveryPlaces);",
        'extra': '{}',
    },
    'Buddy search': {
        'conditions': '{ resultsList: () => mockResultList !== undefined, firstActionable: () => capturedOnPress !== undefined }',
        'watch': "__journeyPerf.watch('rentABuddy#searchBuddies', jest.mocked(searchBuddies));",
        'extra': ('{ initialRows: mockResultList?.initialNumToRender ?? null, rows: Array.isArray(mockResultList?.data) ? mockResultList.data.length : null, '
                  'initialAvatarSources: (() => { try { const l = mockResultList; if (!l || !Array.isArray(l.data)) return null; '
                  'const n = l.initialNumToRender ?? 10; return l.data.slice(0, n).filter((item, index) => l.renderItem({ item, index, separators: {highlight(){},unhighlight(){},updateProps(){}} })?.props?.avatarUrl).length; } catch (e) { return "error:" + e.message; } })() }'),
    },
    'Trail details': {
        'conditions': ("{ title: () => __q().queryByText('Trail a') !== null, "
                       "titleWithSectionsPending: () => __q().queryByText('Trail a') !== null && __q().queryByTestId('trail-modules-loading') !== null }"),
        'watch': '',
        'extra': '{}',
        # time the injected section/owner functions of this test only
        'replace': ("{...deps()}", "{...__journeyPerf.watchAll('trailDeps', deps(), jest.isMockFunction)}"),
    },
    'Trips': {
        'conditions': ("{ screenMounted: () => __q().queryByTestId('trip-detail-scroll') !== null, "
                       "readinessRequested: () => mockFetchTripReadiness.mock.calls.some(c => c[0] === 'trip-abc' && c[1] === false) }"),
        'watch': "__journeyPerf.watch('trips#fetchTripReadiness', mockFetchTripReadiness);",
        'extra': '{}',
    },
    'Booking': {
        'conditions': ("{ formReady: () => __q().queryByText('Select date') !== null, "
                       "pending: () => __q().queryByText('Sending request…') !== null, "
                       "refusalVisible: () => __q().queryByTestId('booking-ineligible-banner') !== null }"),
        'watch': '',
        'extra': '{}',
    },
    'Payer approval': {
        'conditions': ("{ reviewList: () => __q().queryByRole('button', { name: 'Review Food walk' }) !== null, "
                       "decisionReady: () => __q().queryByRole('button', { name: 'Approve my proposed share' }) !== null, "
                       "conflictReconciled: () => __q().queryByText('Your proposed total USD 0.80') !== null }"),
        'watch': "__journeyPerf.watch('ownedApi#fetchOwnedApi', call);",
        'extra': '{}',
    },
}

IMAGE_FN = r'''
// Same queries as RNTL's screen, bound to the probe's root so they also work inside render().
const __q = () => require('@testing-library/react-native').within(globalThis.__journeyPerf.lastRoot.container);
function __journeyImageSources() {
  try {
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      const s = n.props && n.props.source;
      const list = Array.isArray(s) ? s : s ? [s] : [];
      for (const x of list) if (x && typeof x.uri === 'string') out.push(x.uri);
      for (const c of (n.children || [])) walk(c);
    };
    walk(globalThis.__journeyPerf.lastRoot.container);
    return out;
  } catch (e) { return 'unavailable:' + e.message; }
}
'''


def mocked_paths(source: str) -> list[str]:
    return sorted(set(re.findall(r"jest\.mock\(\s*'([^']+)'", source)))


def generate(name: str, source: str, *, mode: str, samples: int, out: Path, meta: dict) -> str:
    _, rel, title, start, end, count, ready = next(c for c in CASES if c[0] == name)
    original = "it('" + title
    pos = source.index(original)
    source = source[:pos] + source[pos:].replace(
        original, f"it.each({json.dumps(list(range(samples)))})('screen performance fixture %i " + title, 1)
    pos = source.index(start, pos)
    probe = PROBES[name]
    if mode == 'probe' and probe.get('replace'):
        old, new = probe['replace']
        stop = source.index(end, pos)
        body = source[pos:stop]
        if old not in body:
            raise ValueError(f'{name}: probe replacement target missing')
        source = source[:pos] + body.replace(old, new, 1) + source[stop:]
    pre = ''
    if name == 'Buddy search':
        pre += 'jest.mocked(searchBuddies).mockClear(); '
    pre += '__journeySample += 1; '
    if mode == 'probe':
        watch_modules = ''.join(
            f"try {{ __journeyPerf.watchModule({json.dumps(p)}, jest.requireMock({json.dumps(p)}), jest.isMockFunction); }} catch {{}} "
            for p in mocked_paths(source))
        pre += (f"__journeyPerf.begin({{ ...__JOURNEY_META, journey: {json.dumps(name)}, sample: __journeySample, readyCondition: {json.dumps(ready)} }}, "
                f"{probe['conditions']}); {watch_modules}{probe['watch']} ")
    pre += 'const __cpu0 = process.cpuUsage(); const __load1 = require("node:os").loadavg()[0]; '
    pre += 'const perfStart = require("node:perf_hooks").performance.now();\n    '
    source = source[:pos] + pre + source[pos:]
    pos = source.index(end, pos) + len(end)
    if mode == 'probe':
        post = (f"\n    __journeyPerf.end({{ plainMs: require('node:perf_hooks').performance.now() - perfStart, ownerCalls: {count}, "
                f"imageSources: __journeyImageSources(), ...({probe['extra']}) }});")
    else:
        post = (f"\n    {{ const __ms = require('node:perf_hooks').performance.now() - perfStart; const __cpu = process.cpuUsage(__cpu0); "
                f"require('node:fs').appendFileSync({json.dumps(str(out))}, JSON.stringify({{ ...__JOURNEY_META, journey: {json.dumps(name)}, "
                f"sample: __journeySample, ms: __ms, ownerCalls: {count}, cpuMs: (__cpu.user + __cpu.system) / 1000, load1: __load1, "
                f"readyCondition: {json.dumps(ready)} }}) + '\\n'); }}")
    source = source[:pos] + post + source[pos:]
    header = (f'const __JOURNEY_META = {json.dumps(meta)};\nlet __journeySample = -1;\n'
              + (IMAGE_FN if mode == 'probe' else '') + '\n')
    return header + source


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--lab', required=True, type=Path)
    ap.add_argument('--version', required=True, help='historical, current, or a variant tree under LAB/work (needs work/<name>/REVISION)')
    ap.add_argument('--mode', required=True, choices=['plain', 'probe'])
    ap.add_argument('--suite', required=True, choices=['native', 'frozen'])
    ap.add_argument('--frozen-tests', type=Path, help='directory holding the frozen test files (default: snapshots/current)')
    ap.add_argument('--round', required=True, type=int)
    ap.add_argument('--samples', type=int, default=8, help='1 warm-up + N-1 measured, per journey')
    ap.add_argument('--journeys', default=','.join(c[0] for c in CASES))
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--log-dir', required=True, type=Path)
    ap.add_argument('--qos', default='utility', help='taskpolicy -c clamp; the sandbox refuses setpriority/nice')
    ap.add_argument('--node-flags', default='', help='V8/Node flags, e.g. --max-opt=1 (JIT control)')
    ap.add_argument('--tag-suffix', default='')
    ap.add_argument('--config', default='', help='override the probe Jest config (e.g. bench/jest/jest.audit.config.js)')
    args = ap.parse_args()

    lab = args.lab.resolve()
    args.log_dir = args.log_dir.resolve()
    args.out = args.out.resolve()
    tree = lab / 'work' / args.version / 'travel-buddy-standalone'
    frozen = (args.frozen_tests or lab / 'snapshots' / 'current' / 'travel-buddy-standalone').resolve()
    tmp = lab / 'tmp' / args.version
    cache = lab / 'tmp' / f'jest-cache-{args.version}'
    for d in (tmp, cache, args.out.parent, args.log_dir):
        d.mkdir(parents=True, exist_ok=True)
    if not (tree / 'node_modules').exists():
        raise SystemExit(f'missing dependency link in {tree}')
    wanted = [j.strip() for j in args.journeys.split(',') if j.strip()]
    meta = {'version': args.version, 'mode': args.mode, 'suite': args.suite, 'round': args.round,
            'revision': next(p for p in (lab / 'snapshots' / args.version / 'REVISION', lab / 'work' / args.version / 'REVISION') if p.exists()).read_text().strip()}
    if args.node_flags:
        meta['nodeFlags'] = args.node_flags
    if len(wanted) == 1:
        meta['isolated'] = True
    tag = f"{args.mode}-{args.suite}-{args.version}-r{args.round:02d}{args.tag_suffix}"
    generated: list[Path] = []
    try:
        for name, rel, *_ in CASES:
            if name not in wanted:
                continue
            src_file = (tree if args.suite == 'native' else frozen) / rel
            text = generate(name, src_file.read_text(), mode=args.mode, samples=args.samples, out=args.out.resolve(), meta=meta)
            target = (tree / rel).with_name('zz-journeyperf-' + Path(rel).name)
            if target.exists():
                raise FileExistsError(target)
            target.write_text(text)
            generated.append(target)
        if not generated:
            raise SystemExit(f'no journey matched {wanted!r}; refusing to run Jest without explicit test paths')
        jest = ['node', *args.node_flags.split(), 'node_modules/jest/bin/jest.js'] if args.node_flags else ['./node_modules/.bin/jest']
        cmd = ['taskpolicy', '-c', args.qos, *jest, '--watchman=false', '--runInBand', '--forceExit',
               '--cacheDirectory', str(cache), '--json', '--outputFile', str(args.log_dir / f'{tag}.jest.json'),
               '-t', 'screen performance fixture', '--runTestsByPath', *map(str, generated)]
        if args.mode == 'probe':
            cmd[3 + len(jest):3 + len(jest)] = ['--config', args.config or str(lab / 'bench' / 'jest' / 'jest.probe.config.js')]
        env = {**os.environ, 'TMPDIR': str(tmp), 'EVENT_MENU_RANKING_MODE': 'shadow', 'JOURNEY_APP_ROOT': str(tree),
               'JOURNEY_PERF_OUT': str(args.out.resolve()), 'CI': 'true', 'TZ': 'UTC'}
        started = time.time()
        with (args.log_dir / f'{tag}.log').open('w') as log:
            log.write('$ ' + ' '.join(cmd) + '\n')
            log.flush()
            result = subprocess.run(cmd, cwd=tree, env=env, stdout=log, stderr=subprocess.STDOUT)
        (args.log_dir / f'{tag}.exit').write_text(f'{result.returncode} {time.time() - started:.1f}s\n')
        return result.returncode
    finally:
        for p in generated:
            p.unlink(missing_ok=True)


if __name__ == '__main__':
    sys.exit(main())
