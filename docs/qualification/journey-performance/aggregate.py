#!/usr/bin/env python3
"""Summaries for the six-journey runs. Round 0 (cache priming) and each invocation's
first sample per journey (warm-up) are excluded from p50/p95; both are reported separately.

usage: aggregate.py LAB  -> writes LAB/out/summary/*.json and prints tables
"""
from __future__ import annotations
import json, random, statistics, sys
from collections import defaultdict
from pathlib import Path

JOURNEYS = ['Discovery', 'Buddy search', 'Trail details', 'Trips', 'Booking', 'Payer approval']
VERSIONS = ['historical', 'current']


def pct(xs, p):
    xs = sorted(xs)
    if not xs:
        return None
    k = (len(xs) - 1) * p / 100
    f = int(k); c = min(f + 1, len(xs) - 1)
    return xs[f] + (xs[c] - xs[f]) * (k - f)


def boot_diff(a, b, stat=statistics.median, n=4000, seed=7):
    """95% bootstrap CI of stat(b) - stat(a)."""
    rnd = random.Random(seed)
    ds = []
    for _ in range(n):
        ra = [a[rnd.randrange(len(a))] for _ in a]
        rb = [b[rnd.randrange(len(b))] for _ in b]
        ds.append(stat(rb) - stat(ra))
    ds.sort()
    return [ds[int(0.025 * n)], ds[int(0.975 * n)]]


def load(path):
    return [json.loads(l) for l in Path(path).read_text().splitlines() if l.strip()]


def describe(xs):
    return {'n': len(xs), 'p50': pct(xs, 50), 'p95': pct(xs, 95), 'mean': statistics.fmean(xs) if xs else None,
            'min': min(xs) if xs else None, 'max': max(xs) if xs else None}


def split(rows, measured_rounds):
    measured, warmups, primes = defaultdict(list), defaultdict(list), defaultdict(list)
    for r in rows:
        key = (r['journey'], r['version'])
        if r['round'] == 0:
            primes[key].append(r)
        elif r['sample'] == 0:
            warmups[key].append(r)
        elif r['round'] in measured_rounds:
            measured[key].append(r)
    return measured, warmups, primes


def plain_summary(rows, rounds):
    measured, warmups, _ = split(rows, rounds)
    out = {}
    for j in JOURNEYS:
        e = {}
        for v in VERSIONS:
            m = measured[(j, v)]
            e[v] = {'elapsed': describe([r['ms'] for r in m]), 'cpu': describe([r['cpuMs'] for r in m]),
                    'warmupElapsedP50': pct([r['ms'] for r in warmups[(j, v)]], 50),
                    'ownerCalls': sorted({json.dumps(r['ownerCalls']) for r in m}),
                    'load1': describe([r['load1'] for r in m])}
        a = [r['ms'] for r in measured[(j, 'historical')]]; b = [r['ms'] for r in measured[(j, 'current')]]
        ca = [r['cpuMs'] for r in measured[(j, 'historical')]]; cb = [r['cpuMs'] for r in measured[(j, 'current')]]
        e['diffElapsedP50'] = {'value': statistics.median(b) - statistics.median(a), 'ci95': boot_diff(a, b)}
        e['diffCpuP50'] = {'value': statistics.median(cb) - statistics.median(ca), 'ci95': boot_diff(ca, cb)}
        # per-round paired medians (alternating order) — a check that the difference is not one round's load
        per_round = {}
        for rd in rounds:
            ma = [r['ms'] for r in measured[(j, 'historical')] if r['round'] == rd]
            mb = [r['ms'] for r in measured[(j, 'current')] if r['round'] == rd]
            if ma and mb:
                per_round[rd] = round(statistics.median(mb) - statistics.median(ma), 3)
        e['perRoundP50Diff'] = per_round
        out[j] = e
    return out


def probe_summary(rows, rounds):
    measured, warmups, _ = split(rows, rounds)
    out = {}
    for j in JOURNEYS:
        e = {}
        for v in VERSIONS:
            m = measured[(j, v)]
            conds = sorted({k for r in m for k in r['conditions']})
            cond = {}
            for k in conds:
                ts = [r['conditions'][k]['t'] for r in m if r['conditions'].get(k)]
                cond[k] = {**describe(ts), 'observed': len(ts), 'unobserved': len(m) - len(ts),
                           'how': sorted({r['conditions'][k]['how'] for r in m if r['conditions'].get(k)})}
            names = defaultdict(list)
            for r in m:
                c = defaultdict(int)
                for call in r['calls']:
                    c[call['name']] += 1
                for k, n in c.items():
                    names[k].append(n)
            calls_by_name = {k: sorted(set(ns)) for k, ns in names.items()}
            # owner settle time = last settled watched call relative to start
            e[v] = {
                'elapsed': describe([r['elapsedMs'] for r in m]),
                'cpu': describe([r['cpuUserMs'] + r['cpuSystemMs'] for r in m]),
                'renderMs': describe([r['renderMs'] for r in m]),
                'commits': sorted({r['commits'] for r in m}),
                'conditions': cond,
                'callsTotal': sorted({r['ownerCallsTotal'] for r in m}),
                'duplicateCalls': sorted({r['duplicateCalls'] for r in m}),
                'callsByName': calls_by_name,
                'imageSources': sorted({json.dumps(r.get('imageSources')) if not isinstance(r.get('imageSources'), list) else len(r['imageSources']) for r in m}, key=str),
                'eventLoopUtilization': describe([r['eventLoopUtilization'] for r in m]),
                'load1': describe([r['load1'] for r in m]),
                'warmupElapsedP50': pct([r['elapsedMs'] for r in warmups[(j, v)]], 50),
            }
        a = [r['elapsedMs'] for r in measured[(j, 'historical')]]; b = [r['elapsedMs'] for r in measured[(j, 'current')]]
        e['diffElapsedP50'] = {'value': statistics.median(b) - statistics.median(a), 'ci95': boot_diff(a, b)}
        ra = [r['renderMs'] for r in measured[(j, 'historical')]]; rb = [r['renderMs'] for r in measured[(j, 'current')]]
        e['diffRenderP50'] = {'value': statistics.median(rb) - statistics.median(ra), 'ci95': boot_diff(ra, rb)}
        out[j] = e
    return out


def main():
    lab = Path(sys.argv[1]).resolve()
    rounds = range(1, 6)
    summary = lab / 'out' / 'summary'
    summary.mkdir(parents=True, exist_ok=True)
    result = {}
    for phase in ['plain-native', 'plain-frozen']:
        f = lab / 'out' / 'raw' / f'screens-{phase}.ndjson'
        if f.exists():
            result[phase] = plain_summary(load(f), rounds)
    f = lab / 'out' / 'raw' / 'screens-probe-frozen.ndjson'
    if f.exists():
        result['probe-frozen'] = probe_summary(load(f), rounds)
    (summary / 'screens.json').write_text(json.dumps(result, indent=2) + '\n')
    for phase in ['plain-native', 'plain-frozen']:
        if phase not in result:
            continue
        print(f'\n## {phase}: elapsed ms (n per version, p50 / p95), CPU p50, p50 diff [95% CI]')
        for j, e in result[phase].items():
            h, c = e['historical'], e['current']
            print(f"{j:15s} n={h['elapsed']['n']}/{c['elapsed']['n']}  H {h['elapsed']['p50']:.2f}/{h['elapsed']['p95']:.2f}  "
                  f"C {c['elapsed']['p50']:.2f}/{c['elapsed']['p95']:.2f}  cpu H {h['cpu']['p50']:.2f} C {c['cpu']['p50']:.2f}  "
                  f"d {e['diffElapsedP50']['value']:+.2f} [{e['diffElapsedP50']['ci95'][0]:+.2f},{e['diffElapsedP50']['ci95'][1]:+.2f}]  "
                  f"dcpu {e['diffCpuP50']['value']:+.2f} [{e['diffCpuP50']['ci95'][0]:+.2f},{e['diffCpuP50']['ci95'][1]:+.2f}]  "
                  f"rounds {e['perRoundP50Diff']}  owner {h['ownerCalls']}/{c['ownerCalls']}  warm-up p50 H {h['warmupElapsedP50']:.1f} C {c['warmupElapsedP50']:.1f}")
    if 'probe-frozen' in result:
        print('\n## probe-frozen: elapsed, render, stop conditions (p50), calls')
        for j, e in result['probe-frozen'].items():
            for v in VERSIONS:
                x = e[v]
                conds = ', '.join(f"{k} {d['p50']:.2f}" + (f" ({d['unobserved']} unobs)" if d['unobserved'] else '') for k, d in x['conditions'].items() if d['p50'] is not None)
                print(f"{j:15s} {v:10s} el {x['elapsed']['p50']:.2f}/{x['elapsed']['p95']:.2f} render {x['renderMs']['p50']:.2f} commits {x['commits']} | {conds} | calls {x['callsTotal']} dup {x['duplicateCalls']} | {x['callsByName']}")
            print(f"{'':15s} diff elapsed {e['diffElapsedP50']['value']:+.2f} {e['diffElapsedP50']['ci95']}  render {e['diffRenderP50']['value']:+.2f} {e['diffRenderP50']['ci95']}")


if __name__ == '__main__':
    main()
