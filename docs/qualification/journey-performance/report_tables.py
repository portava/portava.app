#!/usr/bin/env python3
"""Summaries for the Trail fixture, extra fixtures, one-journey-per-process runs, JIT control,
Trip Detail owned reads, timer calibration and the network audit.

usage: report_tables.py LAB  -> LAB/out/summary/extra.json and printed tables
"""
from __future__ import annotations
import json, statistics, sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from aggregate import pct, boot_diff, describe, load, JOURNEYS, VERSIONS  # noqa: E402


def fmt(d):
    return f"{d['p50']:.2f}/{d['p95']:.2f} (n={d['n']})" if d and d['n'] else 'n/a'


def diff(a, b):
    if not a or not b:
        return None
    return {'value': statistics.median(b) - statistics.median(a), 'ci95': boot_diff(a, b)}


def fdiff(d):
    return f"{d['value']:+.2f} [{d['ci95'][0]:+.2f},{d['ci95'][1]:+.2f}]" if d else 'n/a'


def trail(rows):
    out = {}
    g = defaultdict(list)
    for r in rows:
        g[(r['size'], r['state'], r['version'])].append(r)
    for size in sorted({r['size'] for r in rows}):
        e = {}
        for state in ('cold', 'warm'):
            s = {}
            for v in VERSIONS:
                rs = g[(size, state, v)]
                if not rs:
                    continue
                s[v] = {'elapsed': describe([r['elapsedMs'] for r in rs]), 'cpu': describe([r['cpuMs'] for r in rs]),
                        'reads': sorted({r['reads'] for r in rs}), 'queries': sorted({json.dumps(r['queries'], sort_keys=True) for r in rs}),
                        'visible': sorted({r['visible'] for r in rs}), 'expectedVisible': sorted({r['expectedVisible'] for r in rs}),
                        'orderedMatch': sorted({r['orderedMatch'] for r in rs}), 'unread': sorted({json.dumps(r['unread']) for r in rs}),
                        'importMs': describe([r['importMs'] for r in rs if r.get('importMs')]),
                        'load1': describe([r['load1'] for r in rs])}
            if s:
                a = [r['elapsedMs'] for r in g[(size, state, 'historical')]]
                b = [r['elapsedMs'] for r in g[(size, state, 'current')]]
                ca = [r['cpuMs'] for r in g[(size, state, 'historical')]]
                cb = [r['cpuMs'] for r in g[(size, state, 'current')]]
                s['diffElapsedP50'] = diff(a, b)
                s['diffCpuP50'] = diff(ca, cb)
                e[state] = s
        out[size] = e
    print('\n## Trail servableMembers fixture (8 slots x 4 ms reads): elapsed p50/p95, CPU p50, reads, visible')
    for size, e in out.items():
        for state, s in e.items():
            h, c = s.get('historical'), s.get('current')
            print(f"{size:4d} {state:5s} H {fmt(h['elapsed'])} cpu {h['cpu']['p50']:.2f}  C {fmt(c['elapsed'])} cpu {c['cpu']['p50']:.2f}  "
                  f"d {fdiff(s['diffElapsedP50'])} dcpu {fdiff(s['diffCpuP50'])}  reads {h['reads']}/{c['reads']}  "
                  f"visible {h['visible']}/{c['visible']} exp {c['expectedVisible']} ordered {h['orderedMatch']}/{c['orderedMatch']}")
    return out


def cases_plain(rows):
    out = {}
    for case in ('badges', 'search10'):
        e = {}
        for v in VERSIONS:
            rs = [r for r in rows if r['case'] == case and r['version'] == v]
            key = 'ms' if case == 'badges' else 'elapsedMs'
            warm = [r[key] for r in rs if r['state'] == 'warm']
            cold = [r[key] for r in rs if r['state'] == 'cold']
            x = {'warm': describe(warm), 'cold': describe(cold)}
            if case == 'badges':
                x['reads'] = sorted({r['reads'] for r in rs if r['state'] in ('warm', 'cold')})
                x['decodedBytes'] = sorted({r['decodedBytes'] for r in rs if r['state'] in ('warm', 'cold')})
                x['checks'] = sorted({json.dumps({k: r[k] for k in ('editVisible', 'readsAfterEdit', 'separateSets', 'absentMixReads')}) for r in rs if r['state'] == 'checks'})
            else:
                x['initialRows'] = sorted({r['initialRows'] for r in rs if r['state'] in ('warm', 'cold')})
                x['avatarSources'] = sorted({r['avatarSources'] for r in rs if r['state'] in ('warm', 'cold')})
                x['highPriority'] = sorted({r['highPriority'] for r in rs if r['state'] in ('warm', 'cold')})
                x['searchCalls'] = sorted({r['searchCalls'] for r in rs if r['state'] in ('warm', 'cold')})
                x['pageBoundary'] = sorted({json.dumps({k: r[k] for k in ('pages', 'rows', 'ids')}) for r in rs if r['state'] == 'page-boundary'})
            e[v] = x
        key = 'ms' if case == 'badges' else 'elapsedMs'
        a = [r[key] for r in rows if r['case'] == case and r['version'] == 'historical' and r['state'] == 'warm']
        b = [r[key] for r in rows if r['case'] == case and r['version'] == 'current' and r['state'] == 'warm']
        e['diffWarmP50'] = diff(a, b)
        out[case] = e
    print('\n## Badges (24 lookups over 512 entries) and ten-result Buddy list: warm p50/p95, cold')
    for case, e in out.items():
        h, c = e['historical'], e['current']
        extra = {k: (h[k], c[k]) for k in h if k not in ('warm', 'cold')}
        print(f"{case:9s} warm H {fmt(h['warm'])} C {fmt(c['warm'])} d {fdiff(e['diffWarmP50'])} | cold H {fmt(h['cold'])} C {fmt(c['cold'])}")
        for k, (hv, cv) in extra.items():
            print(f"{'':9s} {k}: H {hv} C {cv}")
    return out


def cases_probe(rows):
    out = {}
    disc = [r for r in rows if r['case'] == 'discoveryPages']
    e = {}
    for v in VERSIONS:
        x = {}
        for j in ('Discovery cold', 'Discovery warm'):
            rs = [r for r in disc if r['version'] == v and r.get('journey') == j]
            first = [r['conditions']['firstList']['t'] for r in rs if r['conditions'].get('firstList')]
            x[j] = {'firstList': describe(first), 'elapsed': describe([r['elapsedMs'] for r in rs]),
                    'renderMs': describe([r['renderMs'] for r in rs]), 'calls': sorted({r['ownerCallsTotal'] for r in rs}),
                    'firstSampleFirstList': [r['conditions']['firstList']['t'] for r in rs if r['sample'] == 0 and r['conditions'].get('firstList')]}
        x['pageBoundary'] = sorted({json.dumps({k: r[k] for k in ('requests', 'pages', 'walkArgs', 'argCounts', 'rows', 'uniqueRows', 'endText')}) for r in disc if r['version'] == v and r.get('state') == 'page-boundary'})
        e[v] = x
    for j in ('Discovery cold', 'Discovery warm'):
        a = [r['conditions']['firstList']['t'] for r in disc if r['version'] == 'historical' and r.get('journey') == j and r['sample'] > 0 and r['conditions'].get('firstList')]
        b = [r['conditions']['firstList']['t'] for r in disc if r['version'] == 'current' and r.get('journey') == j and r['sample'] > 0 and r['conditions'].get('firstList')]
        e['diff ' + j] = diff(a, b)
    out['discoveryPages'] = e
    for case in ('bookingControl', 'payerControl'):
        e = {}
        for v in VERSIONS:
            rs = [r for r in rows if r['case'] == case and r['version'] == v]
            conds = defaultdict(list)
            for r in rs:
                for k, d in r['conditions'].items():
                    if d:
                        conds[k].append(d['t'])
            ex = [{'beforeAck': r.get('beforeAck'), 'afterAck': r.get('afterAck')} for r in rs]
            e[v] = {'n': len(rs), 'conditions': {k: describe(ts) for k, ts in conds.items()},
                    'beforeAck': sorted({json.dumps(x.get('beforeAck'), sort_keys=True) for x in ex}),
                    'afterAck': sorted({json.dumps(x.get('afterAck'), sort_keys=True) for x in ex}),
                    'fixtureDelayMs': sorted({r.get('fixtureDelayMs') for r in rs})}
        out[case] = e
    print('\n## Discovery cold vs warm first list (probe, firstList t p50/p95 excluding sample 0) and page boundary')
    d = out['discoveryPages']
    for v in VERSIONS:
        for j in ('Discovery cold', 'Discovery warm'):
            x = d[v][j]
            print(f"{v:10s} {j:15s} firstList {fmt(x['firstList'])} render {x['renderMs']['p50']} calls {x['calls']} first-sample {['%.1f' % t for t in x['firstSampleFirstList']]}")
        print(f"{v:10s} pages {d[v]['pageBoundary']}")
    for j in ('Discovery cold', 'Discovery warm'):
        print(f"diff {j}: {fdiff(d['diff ' + j])}")
    for case in ('bookingControl', 'payerControl'):
        print(f'\n## {case}')
        for v in VERSIONS:
            x = out[case][v]
            print(f"{v:10s} n={x['n']} delay {x['fixtureDelayMs']} conds {{{', '.join(f'{k}: {fmt(dd)}' for k, dd in x['conditions'].items())}}}")
            print(f"{'':10s} beforeAck {x['beforeAck']}")
            print(f"{'':10s} afterAck  {x['afterAck']}")
    return out


def isolated(rows, steady_from=4):
    """One journey per fresh Jest process: sample 0 = true first render; samples >= steady_from = steady state."""
    out = {}
    print(f'\n## One journey per process (probe, frozen): first sample, samples 1-{steady_from - 1}, steady samples >= {steady_from}')
    for j in JOURNEYS:
        e = {}
        for v in VERSIONS:
            rs = [r for r in rows if r['journey'] == j and r['version'] == v and r['round'] >= 1]
            stop = [c for c in rs[0]['conditions']] if rs else []
            e[v] = {
                'first': describe([r['elapsedMs'] for r in rs if r['sample'] == 0]),
                'early': describe([r['elapsedMs'] for r in rs if 0 < r['sample'] < steady_from]),
                'steady': describe([r['elapsedMs'] for r in rs if r['sample'] >= steady_from]),
                'steadyRender': describe([r['renderMs'] for r in rs if r['sample'] >= steady_from]),
                'firstRender': describe([r['renderMs'] for r in rs if r['sample'] == 0]),
                'steadyConditions': {k: describe([r['conditions'][k]['t'] for r in rs if r['sample'] >= steady_from and r['conditions'].get(k)]) for k in stop},
                'firstConditions': {k: describe([r['conditions'][k]['t'] for r in rs if r['sample'] == 0 and r['conditions'].get(k)]) for k in stop},
                'calls': sorted({r['ownerCallsTotal'] for r in rs}),
            }
        a = [r['elapsedMs'] for r in rows if r['journey'] == j and r['version'] == 'historical' and r['sample'] >= steady_from and r['round'] >= 1]
        b = [r['elapsedMs'] for r in rows if r['journey'] == j and r['version'] == 'current' and r['sample'] >= steady_from and r['round'] >= 1]
        fa = [r['elapsedMs'] for r in rows if r['journey'] == j and r['version'] == 'historical' and r['sample'] == 0 and r['round'] >= 1]
        fb = [r['elapsedMs'] for r in rows if r['journey'] == j and r['version'] == 'current' and r['sample'] == 0 and r['round'] >= 1]
        e['diffSteadyP50'] = diff(a, b)
        e['diffFirstP50'] = diff(fa, fb)
        ra = [r['renderMs'] for r in rows if r['journey'] == j and r['version'] == 'historical' and r['sample'] >= steady_from and r['round'] >= 1]
        rb = [r['renderMs'] for r in rows if r['journey'] == j and r['version'] == 'current' and r['sample'] >= steady_from and r['round'] >= 1]
        e['diffSteadyRenderP50'] = diff(ra, rb)
        per = {}
        for rd in sorted({r['round'] for r in rows if r['round'] >= 1}):
            x = [r['elapsedMs'] for r in rows if r['journey'] == j and r['round'] == rd and r['sample'] == 0 and r['version'] == 'historical']
            y = [r['elapsedMs'] for r in rows if r['journey'] == j and r['round'] == rd and r['sample'] == 0 and r['version'] == 'current']
            if x and y:
                per[rd] = round(y[0] - x[0], 1)
        e['firstPerRound'] = per
        loads = sorted(r['load1'] for r in rows if r['journey'] == j and r['round'] >= 1 and r.get('load1') is not None)
        e['load1'] = {'min': loads[0], 'p50': pct(loads, 50), 'max': loads[-1]} if loads else None
        out[j] = e
        h, c = e['historical'], e['current']
        print(f"{j:15s} first H {fmt(h['first'])} C {fmt(c['first'])} d {fdiff(e['diffFirstP50'])} | early H {fmt(h['early'])} C {fmt(c['early'])} | "
              f"steady H {fmt(h['steady'])} C {fmt(c['steady'])} d {fdiff(e['diffSteadyP50'])} | steady render H {h['steadyRender']['p50']} C {c['steadyRender']['p50']} d {fdiff(e['diffSteadyRenderP50'])}")
        for k in h['steadyConditions']:
            hs, cs = h['steadyConditions'][k], c['steadyConditions'].get(k)
            hf, cf = h['firstConditions'].get(k), c['firstConditions'].get(k)
            print(f"{'':15s}   {k:28s} steady H {fmt(hs)} C {fmt(cs)} | first H {fmt(hf)} C {fmt(cf)}")
        if e['load1']:
            print(f"{'':15s}   first-sample d per round (C - H) {e['firstPerRound']}  load1 min {e['load1']['min']:.1f} p50 {e['load1']['p50']:.1f} max {e['load1']['max']:.1f}  calls H {h['calls']} C {c['calls']}")
    return out


def by_sample(rows, journeys):
    out = {}
    for j in journeys:
        for v in VERSIONS:
            rs = [r for r in rows if r['journey'] == j and r['version'] == v and r['round'] >= 1]
            out[f'{j}|{v}'] = {s: pct([r['elapsedMs'] for r in rs if r['sample'] == s], 50) for s in sorted({r['sample'] for r in rs})}
    return out


def pair(rows, a_name, b_name, value, rounds=range(1, 6)):
    """Measured rounds only, sample 0 (warm-up) excluded; per-round paired p50 difference b - a."""
    m = lambda v: [r for r in rows if r['version'] == v and r['round'] in rounds and r['sample'] > 0]
    a, b = [value(r) for r in m(a_name)], [value(r) for r in m(b_name)]
    per = {}
    for rd in rounds:
        xa = [value(r) for r in m(a_name) if r['round'] == rd]; xb = [value(r) for r in m(b_name) if r['round'] == rd]
        if xa and xb:
            per[rd] = round(statistics.median(xb) - statistics.median(xa), 3)
    return {a_name: describe(a), b_name: describe(b), 'diffP50': diff(a, b), 'perRound': per}


def zonefmt(plain, probe, title='Attribution variant: Payer approval, current vs current with one zone formatter per zone'):
    out = {}
    loads = sorted(r['load1'] for r in plain + probe if r.get('load1') is not None)
    print(f'\n## {title}' + (f' (load1 {loads[0]:.1f}-{loads[-1]:.1f})' if loads else ''))
    if plain:
        out['plainElapsed'] = pair(plain, 'current', 'current-zonefmt', lambda r: r['ms'])
        out['plainCpu'] = pair(plain, 'current', 'current-zonefmt', lambda r: r['cpuMs'])
        out['ownerCalls'] = sorted({(r['version'], json.dumps(r['ownerCalls'])) for r in plain})
    if probe:
        out['probeElapsed'] = pair(probe, 'current', 'current-zonefmt', lambda r: r['elapsedMs'])
        out['probeRender'] = pair(probe, 'current', 'current-zonefmt', lambda r: r['renderMs'])
        for k in ('reviewList', 'decisionReady', 'conflictReconciled'):
            out['probe ' + k] = pair([r for r in probe if r['conditions'].get(k)], 'current', 'current-zonefmt', lambda r, k=k: r['conditions'][k]['t'])
        out['calls'] = sorted({(r['version'], r['ownerCallsTotal'], r['duplicateCalls']) for r in probe})
    for k, e in out.items():
        if isinstance(e, dict):
            print(f"{k:28s} current {fmt(e['current'])}  variant {fmt(e['current-zonefmt'])}  d {fdiff(e['diffP50'])}  rounds {e['perRound']}")
        else:
            print(f"{k:28s} {e}")
    return out


def trail_fixture(rows):
    out = {}
    print('\n## Trail fixture with fixture-wait accounting (warm samples): elapsed, union of fixture waits, outside-fixture time, CPU')
    for size in sorted({r['size'] for r in rows}):
        e = {}
        for v in VERSIONS:
            rs = [r for r in rows if r['size'] == size and r['version'] == v and r['state'] == 'warm']
            e[v] = {k: describe([r[k] for r in rs]) for k in ('elapsedMs', 'fixtureUnionMs', 'outsideFixtureMs', 'cpuMs', 'fixtureLateMsMax')}
            e[v]['reads'] = sorted({r['reads'] for r in rs}); e[v]['orderedMatch'] = sorted({r['orderedMatch'] for r in rs})
            e[v]['visible'] = sorted({r['visible'] for r in rs})
        for k in ('elapsedMs', 'outsideFixtureMs', 'cpuMs'):
            e['diff ' + k] = diff([r[k] for r in rows if r['size'] == size and r['version'] == 'historical' and r['state'] == 'warm'],
                                  [r[k] for r in rows if r['size'] == size and r['version'] == 'current' and r['state'] == 'warm'])
        out[size] = e
        h, c = e['historical'], e['current']
        print(f"{size:4d} elapsed H {fmt(h['elapsedMs'])} C {fmt(c['elapsedMs'])} d {fdiff(e['diff elapsedMs'])} | fixture union H {h['fixtureUnionMs']['p50']:.2f} C {c['fixtureUnionMs']['p50']:.2f} "
              f"| outside H {h['outsideFixtureMs']['p50']:.2f} C {c['outsideFixtureMs']['p50']:.2f} d {fdiff(e['diff outsideFixtureMs'])} | cpu H {h['cpuMs']['p50']:.2f} C {c['cpuMs']['p50']:.2f} "
              f"| late max p50 H {h['fixtureLateMsMax']['p50']:.2f} C {c['fixtureLateMsMax']['p50']:.2f} | reads {h['reads']}/{c['reads']} visible {h['visible']}/{c['visible']} ordered {h['orderedMatch']}/{c['orderedMatch']}")
    cold = {v: [r for r in rows if r['version'] == v and r['state'] == 'cold'] for v in VERSIONS}
    out['cold'] = {v: {'elapsed': describe([r['elapsedMs'] for r in cold[v]]), 'importMs': describe([r['importMs'] for r in cold[v]]),
                       'outside': describe([r['outsideFixtureMs'] for r in cold[v]])} for v in VERSIONS}
    for v in VERSIONS:
        x = out['cold'][v]
        print(f"cold {v:10s} first resolution {fmt(x['elapsed'])} outside-fixture {fmt(x['outside'])} import {fmt(x['importMs'])}")
    return out


def main():
    lab = Path(sys.argv[1]).resolve()
    raw = lab / 'out' / 'raw'
    result = {}
    if (raw / 'trail.ndjson').exists():
        result['trail'] = trail(load(raw / 'trail.ndjson'))
    if (raw / 'cases-plain.ndjson').exists():
        result['casesPlain'] = cases_plain(load(raw / 'cases-plain.ndjson'))
    if (raw / 'cases-probe.ndjson').exists():
        result['casesProbe'] = cases_probe(load(raw / 'cases-probe.ndjson'))
    iso = raw / 'screens-probe-isolated-quiet.ndjson'
    if not iso.exists():
        iso = raw / 'screens-probe-isolated.ndjson'
    if iso.exists():
        print(f'\n(one-journey-per-process source: {iso.name})')
        rows = load(iso)
        result['isolated'] = isolated(rows)
        result['isolatedBySampleP50'] = by_sample(rows, JOURNEYS)
        print('\n## Per-sample p50 elapsed, one journey per process')
        for k, s in result['isolatedBySampleP50'].items():
            print(f"{k:28s} " + ' '.join(f"{v:6.1f}" for v in s.values()))
    if (raw / 'screens-probe-maxopt1.ndjson').exists():
        rows = load(raw / 'screens-probe-maxopt1.ndjson')
        result['maxopt1BySampleP50'] = by_sample(rows, ['Trips', 'Booking'])
        print('\n## JIT control (--max-opt=1): per-sample p50 elapsed')
        for k, s in result['maxopt1BySampleP50'].items():
            print(f"{k:28s} " + ' '.join(f"{v:6.1f}" for v in s.values()))
    jd, jm = raw / 'screens-probe-jitdefault.ndjson', raw / 'screens-probe-quiet-maxopt1.ndjson'
    if jd.exists() and jm.exists():
        e = {}
        print('\n## JIT control (same quiet pass): per-sample p50 elapsed, default tiers vs --max-opt=1')
        for label, f in (('default', jd), ('maxopt1', jm)):
            rows = load(f)
            e[label] = by_sample(rows, ['Trips', 'Booking'])
            for k, smp in e[label].items():
                print(f"{label:8s} {k:22s} " + ' '.join(f"{v:6.1f}" for v in smp.values()))
            for j in ('Trips', 'Booking'):
                for v in VERSIONS:
                    rs = [r for r in rows if r['journey'] == j and r['version'] == v]
                    early = [r['elapsedMs'] for r in rs if 1 <= r['sample'] <= 3]
                    late = [r['elapsedMs'] for r in rs if r['sample'] >= 8]
                    e[label][f'{j}|{v}|early1-3/late8-11'] = (pct(early, 50), pct(late, 50))
                    print(f"{label:8s} {j}|{v}: samples 1-3 p50 {pct(early, 50):.1f}  samples 8-11 p50 {pct(late, 50):.1f}  ratio {pct(early, 50) / pct(late, 50):.2f}")
        result['jitControl'] = e
    if (raw / 'trail-quiet.ndjson').exists():
        result['trailQuiet'] = trail_fixture(load(raw / 'trail-quiet.ndjson'))
    if (raw / 'intl-count.ndjson').exists():
        rows = load(raw / 'intl-count.ndjson')
        e = {}
        print('\n## Payer approval: date formatters built and toLocaleString calls per sample (counting run)')
        for v in ('historical', 'current', 'current-zonefmt'):
            rs = [r for r in rows if r['version'] == v]
            e[v] = {'intlFormattersBuilt': [r.get('intlFormattersBuilt') for r in rs], 'toLocaleStringCalls': [r.get('toLocaleStringCalls') for r in rs]}
            print(f"{v:16s} formatters built {e[v]['intlFormattersBuilt']}  toLocaleString {e[v]['toLocaleStringCalls']}")
        result['intlCount'] = e
    if (raw / 'cases-owned.ndjson').exists():
        rows = load(raw / 'cases-owned.ndjson')
        e = {}
        print('\n## Trip Detail owned reads on mount (live owner, reads held pending)')
        for v in VERSIONS:
            rs = [r for r in rows if r['version'] == v]
            e[v] = {'ownedRequests': sorted({r['ownedRequests'] for r in rs}), 'duplicateRequests': sorted({r['duplicateRequests'] for r in rs}),
                    'byPath': sorted({json.dumps(r['byPath'], sort_keys=True) for r in rs}),
                    'ownerCaptures': sorted({r['ownerCaptures'] for r in rs}),
                    'capturesByCaller': sorted({json.dumps(r['capturesByCaller'], sort_keys=True) for r in rs}),
                    'networkAttempts': sorted({r['networkAttempts'] for r in rs})}
            print(f"{v:10s} requests {e[v]['ownedRequests']} dup {e[v]['duplicateRequests']} captures {e[v]['ownerCaptures']} network {e[v]['networkAttempts']}")
            for p in e[v]['byPath']:
                print(f"{'':10s} {p}")
            for p in e[v]['capturesByCaller']:
                print(f"{'':10s} {p}")
        result['tripsOwned'] = e
    if (raw / 'timer-calibration.ndjson').exists():
        result['timerCalibration'] = load(raw / 'timer-calibration.ndjson')
        print('\n## Timer calibration (lateness of setTimeout)')
        for r in result['timerCalibration']:
            print(f"{r['tag']:24s} target {r['targetMs']:3d} ms late p50 {r['lateP50']:.2f} p95 {r['lateP95']:.2f} max {r['lateMax']:.2f} load1 {r['load1']:.1f}")
    zp, zq = raw / 'zonefmt-plain.ndjson', raw / 'zonefmt-probe.ndjson'
    if zp.exists() or zq.exists():
        result['zonefmt'] = zonefmt(load(zp) if zp.exists() else [], load(zq) if zq.exists() else [])
    zp, zq = raw / 'zonefmt-quiet-plain.ndjson', raw / 'zonefmt-quiet-probe.ndjson'
    if zp.exists() and zq.exists():
        result['zonefmtQuiet'] = zonefmt(load(zp), load(zq), 'Attribution variant, quiet machine: Payer approval, current vs one zone formatter per zone')
    tq = raw / 'screens-probe-quiet-tiers.ndjson'
    if tq.exists():
        rows = load(tq)
        e = {}
        print('\n## Compiler-tier controls (quiet): per-sample p50 elapsed / render, Trips + Booking')
        for fl in sorted({r.get('nodeFlags') for r in rows}):
            sub = [r for r in rows if r.get('nodeFlags') == fl]
            e[fl] = {}
            for j in ('Trips', 'Booking'):
                for v in VERSIONS:
                    rs = [r for r in sub if r['journey'] == j and r['version'] == v]
                    smp = sorted({r['sample'] for r in rs})
                    el = [pct([r['elapsedMs'] for r in rs if r['sample'] == k], 50) for k in smp]
                    rd = [pct([r['renderMs'] for r in rs if r['sample'] == k], 50) for k in smp]
                    early = pct([r['elapsedMs'] for r in rs if 1 <= r['sample'] <= 3], 50)
                    late = pct([r['elapsedMs'] for r in rs if r['sample'] >= 8], 50)
                    e[fl][f'{j}|{v}'] = {'elapsed': el, 'render': rd, 'early1-3': early, 'late8-11': late}
                    print(f"{fl:14s} {j}|{v:10s} " + ' '.join(f'{x:6.1f}' for x in el) + f"  | 1-3 {early:.1f} 8-11 {late:.1f} ratio {early / late:.2f}")
                    print(f"{'':14s} {'render':19s} " + ' '.join(f'{x:6.1f}' for x in rd))
        result['tierControls'] = e
    if (raw / 'trail-fixture.ndjson').exists():
        result['trailFixture'] = trail_fixture(load(raw / 'trail-fixture.ndjson'))
    if (raw / 'intl-label.ndjson').exists():
        result['intlLabel'] = load(raw / 'intl-label.ndjson')
        print('\n## Label micro-measurement (microseconds per label)')
        for r in result['intlLabel']:
            print(f"{r['label']:48s} p50 {r['usPerCallP50']:.2f} us (min {r['usPerCallMin']:.2f}, max {r['usPerCallMax']:.2f})  labels compared {r['compared']} mismatches {r['mismatches']}")
    if (raw / 'screens-audit.ndjson').exists():
        rows = load(raw / 'screens-audit.ndjson')
        result['auditRuns'] = sorted({(r['version'], r['journey']) for r in rows})
    if (raw / 'network-audit.ndjson').exists():
        rows = load(raw / 'network-audit.ndjson')
        result['networkAudit'] = {'attempts': len(rows), 'kinds': Counter(r['kind'] for r in rows), 'urls': sorted({r['url'] for r in rows})}
        print('\n## Network audit:', result['networkAudit'])
    (lab / 'out' / 'summary' / 'extra.json').write_text(json.dumps(result, indent=2, default=str) + '\n')


if __name__ == '__main__':
    main()
