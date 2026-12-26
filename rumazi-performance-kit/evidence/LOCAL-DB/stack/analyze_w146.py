#!/usr/bin/env python3
"""Summarise LOCAL-DB W146 runs that kept their raw samples.

Design: R rounds; in each round every arm present runs once (5 warm-up + 20
measured requests), with the arm order rotated from round to round. An arm
added later has fewer rounds; each comparison uses only the rounds BOTH of its
arms ran in. Samples inside a
run share that moment's host load, so a run is a BLOCK, not 20 independent
draws. Uncertainty is therefore taken by resampling ROUNDS (keeping the arms
of a round together), not individual requests.

Usage: analyze_w146.py <dir with w146.samples.<arm>.round<i>.txt> [--json out.json]
Stdlib only. Deterministic (seed 20261226).
"""
import json, math, pathlib, random, re, sys

def pct(xs, p):
    s = sorted(xs); return s[max(0, math.ceil(p * len(s)) - 1)]

def load(d):
    runs = {}
    for f in sorted(pathlib.Path(d).glob('w146.samples.*.round*.txt')):
        m = re.match(r'w146\.samples\.(\w+)\.round(\d+)\.txt', f.name)
        t = f.read_text()
        sm = re.search(r'^\[samples\] (\[.*\])$', t, re.M)
        if not sm: continue
        head = t.split('\n', 1)[0]
        runs.setdefault(m.group(1), {})[int(m.group(2))] = {
            'samples': json.loads(sm.group(1)),
            'reads': int(re.search(r'reads=(\d+)', t).group(1)),
            'commit': re.search(r'commit=(\w+)', head).group(1),
            'load1': float(re.search(r'load: ([\d.]+)', head).group(1)),
            'pass': re.search(r'ℹ pass (\d+)', t).group(1), 'fail': re.search(r'ℹ fail (\d+)', t).group(1),
            'rows_landed_by_one_page': (lambda m: int(m.group(1)) if m else None)(re.search(r'^\[rows\] rank_events rows landed by one page: (-?\d+)', t, re.M)),
        }
    return runs

def main():
    d = sys.argv[1]; runs = load(d); arms = [a for a in ('baseline', 'perf001', 'perf003', 'perf004') if a in runs]
    out = {'samples_per_run': 20, 'arms': {}, 'comparisons': {}}
    for a in arms:
        rounds = sorted(runs[a])
        per = [runs[a][r] for r in rounds]; pooled = [x for r in per for x in r['samples']]
        out['arms'][a] = {
            'rounds': rounds,
            'rank_events_rows_landed_by_one_page': sorted({r['rows_landed_by_one_page'] for r in per if r['rows_landed_by_one_page'] is not None}),
            'commit': sorted({r['commit'] for r in per}), 'reads_per_page': sorted({r['reads'] for r in per}),
            'harness_cases_failed': sorted({r['fail'] for r in per}),
            'run_p50_ms': [round(pct(r['samples'], .5), 1) for r in per], 'run_p95_ms': [round(pct(r['samples'], .95), 1) for r in per],
            'host_load_1m_at_start': [r['load1'] for r in per],
            'pooled_n': len(pooled), 'pooled_p50_ms': round(pct(pooled, .5), 1), 'pooled_p95_ms': round(pct(pooled, .95), 1),
            'pooled_mean_ms': round(sum(pooled) / len(pooled), 1), 'pooled_min_ms': round(min(pooled), 1), 'pooled_max_ms': round(max(pooled), 1),
        }
    rng = random.Random(20261226)
    def compare(a, b):
        rounds = sorted(set(runs[a]) & set(runs[b]))
        pa = {r: runs[a][r]['samples'] for r in rounds}; pb = {r: runs[b][r]['samples'] for r in rounds}
        d50 = [pct(pa[r], .5) - pct(pb[r], .5) for r in rounds]
        res = {'baseline': a, 'candidate': b, 'rounds_used': rounds,
               'paired_run_p50_difference_ms': [round(x, 1) for x in d50],
               'rounds_candidate_faster_at_p50': sum(1 for x in d50 if x > 0), 'rounds': len(rounds)}
        boots = {'p50_ratio': [], 'p95_ratio': [], 'mean_ratio': []}
        for _ in range(10000):
            pick = [rng.choice(rounds) for _ in rounds]
            xa = [x for r in pick for x in pa[r]]; xb = [x for r in pick for x in pb[r]]
            boots['p50_ratio'].append(pct(xb, .5) / pct(xa, .5)); boots['p95_ratio'].append(pct(xb, .95) / pct(xa, .95))
            boots['mean_ratio'].append((sum(xb) / len(xb)) / (sum(xa) / len(xa)))
        xa = [x for r in rounds for x in pa[r]]; xb = [x for r in rounds for x in pb[r]]
        point = {'p50_ratio': pct(xb, .5) / pct(xa, .5), 'p95_ratio': pct(xb, .95) / pct(xa, .95), 'mean_ratio': (sum(xb) / len(xb)) / (sum(xa) / len(xa))}
        for k, v in boots.items():
            v.sort(); res[k] = {'point': round(point[k], 3), 'ci95': [round(v[249], 3), round(v[9749], 3)]}
        return res
    pairs = [('baseline', 'perf001'), ('perf001', 'perf003'), ('perf003', 'perf004'), ('baseline', 'perf003'), ('baseline', 'perf004')]
    for a, b in pairs:
        if a in arms and b in arms: out['comparisons'][f'{a}->{b}'] = compare(a, b)
    out['method'] = 'ratio = candidate / baseline of pooled samples; 95% interval from 10,000 resamples of ROUNDS with the arms of a round kept together (seed 20261226). An interval wholly below 1 is a resolved reduction.'
    s = json.dumps(out, indent=2)
    if '--json' in sys.argv: pathlib.Path(sys.argv[sys.argv.index('--json') + 1]).write_text(s + '\n')
    print(s)
main()
