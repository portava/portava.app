#!/usr/bin/env python3
"""Second LOCAL-DB series: ratio of pooled p50/p95 per pair and condition, 95% interval by resampling rounds.
Usage: analyze.py RAW_DIR [OUT.json]"""
import json, math, pathlib, random, re, statistics, sys
raw = pathlib.Path(sys.argv[1]); runs = {}; bad = []
for f in sorted(raw.glob("w146.samples.*.round*.txt")):
    arm, cond, r = re.match(r"w146\.samples\.(\w+)\.(\w+)\.round(\d+)\.txt", f.name).groups()
    t = f.read_text(errors="replace")
    s = re.search(r"\[samples\] (\[.*?\])", t); ok = "ℹ pass 16" in t and "ℹ fail 0" in t
    if not s or not ok: bad.append(f.name)
    if s: runs.setdefault((cond, arm), {})[int(r)] = dict(x=json.loads(s[1]), reads=int(re.search(r"reads=(\d+)", t)[1]), rows=int(re.search(r"landed by one page: (\d+)", t)[1]))
q = lambda xs, p: sorted(xs)[max(0, math.ceil(p * len(xs)) - 1)]
pool = lambda d, rs: [v for r in rs for v in d[r]["x"]]
out = {"runs_not_16_of_16": bad, "arms": {}, "pairs": {}}
for (c, a), d in runs.items():
    xs = pool(d, d)
    out["arms"][f"{c}/{a}"] = dict(rounds=len(d), n=len(xs), p50=q(xs, .5), p95=q(xs, .95), requests=sorted({v["reads"] for v in d.values()}), rows=sorted({v["rows"] for v in d.values()}))
for c in ("loopback", "delay10"):
    for a, b in (("perf004", "perf005"), ("perf005", "perf002a"), ("perf004", "perf002a"), ("baseline", "perf004"), ("baseline", "perf002a")):
        A, B = runs.get((c, a), {}), runs.get((c, b), {}); rs = sorted(set(A) & set(B)); rng = random.Random(20261226)
        if len(rs) < 2: continue
        res = {"rounds": len(rs), "faster_rounds": sum(q(B[r]["x"], .5) < q(A[r]["x"], .5) for r in rs)}
        for name, p in (("p50", .5), ("p95", .95)):
            bs = []
            for _ in range(10000):
                k = rng.choices(rs, k=len(rs)); bs.append(q(pool(B, k), p) / q(pool(A, k), p))
            bs.sort(); res[name] = [round(v, 3) for v in (q(pool(B, rs), p) / q(pool(A, rs), p), bs[249], bs[9749])]
        res["p50_reduction_claimed"] = res["p50"][2] < 1
        out["pairs"][f"{c}: {a} -> {b}"] = res
if len(sys.argv) > 2: pathlib.Path(sys.argv[2]).write_text(json.dumps(out, indent=1))
for k in ("arms", "pairs"): [print(n, json.dumps(v)) for n, v in out[k].items()]
print("not 16/16:", bad)
