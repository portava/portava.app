"""Replay shared JSON in the app and the retained v2 PDE. No services or DB."""
import argparse
import hashlib
import json
import random
import subprocess
import sys
from tempfile import TemporaryDirectory
from copy import deepcopy
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = HERE.parents[2] / 'artifacts/api-server'
MAX = 2**53 - 1


def cases():
    base = json.loads((HERE / 'events.json').read_text())
    yield 'route-example', base
    for size in (0, 1, 8, 18, 19, 64, 256, 257):
        rows, ctx = world(size, k=4)
        yield f'catalog-{size}', dict(candidates=rows, context=ctx)
    rows, ctx = world(257)
    del ctx['routes'][rows[-1]['place_id']]
    rows[-1]['place_id'] = rows[0]['place_id']
    yield 'oversize-catalog-valid-routes', dict(candidates=rows, context=ctx)
    for key, value in [
        ('visibility', 'restricted'), ('availability', 'UNKNOWN'), ('safety', 'FAIL'),
        ('capacity', None), ('capacity', 1), ('capacity', 2), ('currency', 'EUR'),
        ('city_id', 'elsewhere'), ('cost_minor', 10001), ('cost_minor', 10000),
        ('cost_minor', True), ('duration_s', 1.5), ('categories', ['food', 'food']),
        ('quality_bp', -1), ('unexpected_field', 1),
    ]:
        rows, ctx = world(1)
        rows[0][key] = value
        yield f'{key}-{value}', dict(candidates=rows, context=ctx)
    for mode in ['expiry-before', 'expiry-at', 'expiry-after', 'future-source',
                 'route-missing', 'route-expired', 'wrong-origin', 'private-grant',
                 'hidden', 'blocked', 'requirements', 'exact-return', 'late-return',
                 'exact-budget', 'over-budget', 'zero-budget', 'overflow', 'large-integers',
                 'unicode-ties', 'duplicate-id', 'missing-route-cost', 'bad-evidence',
                 'unknown-context', 'consented-history', 'ignored-history', 'no-history']:
        rows, ctx = world(3)
        c = rows[0]
        r = ctx['routes'][c['place_id']]
        now = ctx['now_s']
        if mode.startswith('expiry-'):
            c['source']['valid_until_s'] = now + {'expiry-before': 1, 'expiry-at': 0, 'expiry-after': -1}[mode]
        elif mode == 'future-source': c['source']['observed_s'] = now + 1
        elif mode == 'route-missing': del ctx['routes'][c['place_id']]
        elif mode == 'route-expired': r['valid_until_s'] = now
        elif mode == 'wrong-origin': r['origin_id'] = 'other'
        elif mode == 'private-grant': c.update(visibility='restricted', allowed_viewers=[ctx['viewer_id']])
        elif mode == 'hidden': ctx['hidden_ids'] = [c['candidate_id']]
        elif mode == 'blocked': ctx['blocked_creators'] = [c['creator_id']]
        elif mode == 'requirements': ctx['requirements'] = ['step-free']
        elif mode in ('exact-return', 'late-return'):
            r['return_s'] = ctx['window_end_s'] - now - c['duration_s'] - r['out_s'] + int(mode == 'late-return')
        elif mode in ('exact-budget', 'over-budget'): r['cost_minor'] = ctx['budget_minor'] - c['cost_minor'] + int(mode == 'over-budget')
        elif mode == 'zero-budget': ctx['budget_minor'] = c['cost_minor'] = 0
        elif mode == 'overflow': r['cost_minor'] = MAX
        elif mode == 'large-integers':
            ctx['budget_minor'] = MAX
            c['cost_minor'] = (MAX * 4333) // 10000 + 1
            c['evidence'].update(exposures=MAX, successes=(MAX * 6829) // 10000)
        elif mode == 'unicode-ties':
            ctx['viewer_id'] = '旅人🌙'
            for row, place in zip(rows, ['100', '\ue000', '𐀀']):
                ctx['routes'][place] = ctx['routes'].pop(row['place_id'])
                row['place_id'] = place
        elif mode == 'duplicate-id': rows.append(deepcopy(c))
        elif mode == 'missing-route-cost': del r['cost_minor']
        elif mode == 'bad-evidence': c['evidence']['successes'] = MAX
        elif mode == 'unknown-context': ctx['private_detail'] = 1
        elif mode == 'consented-history': ctx['personalization_consent'] = True
        elif mode == 'ignored-history': ctx['history_interests'] = {'food': 1234}
        elif mode == 'no-history': ctx['history_interests'] = {}
        yield mode, dict(candidates=rows, context=ctx)

    rng = random.Random(42023)
    for index in range(28):
        rows, ctx = world(rng.choice([4, 7, 12, 18, 19, 32]), k=rng.randint(1, 5))
        ctx['personalization_consent'] = bool(index % 2)
        for i, row in enumerate(rows):
            row.update(creator_id=rng.choice([None, 'one', 'two']), place_id='place-' + str(i // 2),
                       categories=[rng.choice(['food','culture','nature'])], quality_bp=rng.randint(0,10000),
                       cost_minor=rng.randint(0,11000))
            n = rng.randrange(45)
            row['evidence'].update(exposures=n, successes=rng.randint(0,n), trend_bp=rng.randint(0,10000))
        for reverse in (False, True):
            yield f'menu-{index}-reverse-{reverse}', dict(context=ctx, candidates=rows[::-1] if reverse else rows)


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n')


def compare_http_receipts(rows):
    mismatches = []
    with TemporaryDirectory() as directory:
        store = Path(directory) / 'requests.sqlite'
        service = DiscoveryService(store, None)
        for name, row in rows:
            body = row['legacy_body'].encode('utf-8')
            returned = service.recommend(row['candidates'], row['context'], mode='SHADOW', legacy_bytes=body)
            if returned != body or service.last_diagnostic != row['diagnostic']:
                mismatches.append(name)
        if store.exists():
            raise ValueError('SHADOW created a recommendation request store')
    return mismatches


def compare(ref, output, owner_exports, http_exports):
    output.mkdir(parents=True, exist_ok=True)
    inputs = output / 'inputs.json'
    corpus = [dict(name=f'{surface}/{name}', candidates=row['candidates'], context=dict(row['context'], surface=surface))
                   for name, row in cases() for surface in ('pulse','trip_planning')]
    observed = {}
    http_rows = []
    for owner_export in [*owner_exports, *http_exports]:
        exported = json.loads(owner_export.read_text())
        if {r['context']['surface'] for r in exported} != {'pulse', 'trip_planning'}:
            raise ValueError('Owner export must exercise both surfaces')
        for row in exported:
            name = 'owner/' + row['name']
            if name in observed:
                raise ValueError('Duplicate owner comparison ' + name)
            if owner_export in http_exports:
                http_rows.append((name, row))
            observed[name] = row['shadow']
            corpus.append(dict(name=name, candidates=row['candidates'], context=row['context']))
    write(inputs, corpus)
    # Both processes consume this file after serialization. Expected answers
    # never enter the app runner.
    reference = []
    for row in json.loads(inputs.read_text()):
        try:
            result = rank(row['candidates'], row['context'])
            evaluated, rejections = score_candidates(row['candidates'], row['context'])
            scored = []
            for value in evaluated:
                t = value['timing']
                scored.append(dict(id=value['item']['candidate_id'], features=value['features'],
                                   utility=value['utility_bp'], tie=value['tie'], explorer=value['exploration'],
                                   timing=dict(start=t['start_s'], end=t['end_s'], returned=t['return_s'],
                                               total=t['total_cost_minor'])))
            rejected = {}
            for item in row['candidates']:
                reason, _ = eligibility(item, row['context'])
                if reason:
                    rejected[item['candidate_id']] = reason
            reference.append(dict(name=row['name'], result=result, rejections=rejections,
                                  scored=scored, rejected=rejected))
        except PDEError as e:
            reference.append(dict(name=row['name'], error=e.code))
    golden = json.loads((HERE/'events.expected.json').read_text())
    for fixture in reference:
        if fixture['name'].endswith('/route-example'):
            surface = fixture['name'].split('/')[0]
            if {k: fixture[k] for k in ('result', 'rejections')} != golden[surface]:
                raise ValueError(f'{surface} HTTP regression fixture differs from the checked reference')
    write(output/'reference.json', reference)
    with (output/'app.json').open('w') as out:
        subprocess.run(['node','--import','tsx/esm','src/scripts/replayMasterRanking.ts',str(inputs.resolve())],
                       cwd=API, stdout=out, check=True)
    actual = json.loads((output/'app.json').read_text())
    mismatches = [a['name'] for a,b in zip(reference,actual) if a != b]
    shadow_mismatches = [row['name'] for row in reference if row['name'] in observed
                         and {k: row.get(k) for k in ('result','rejections')} != observed[row['name']]]
    receipt_mismatches = compare_http_receipts(http_rows)
    summary = dict(http_receipts=len(http_rows), http_receipt_mismatches=receipt_mismatches, owner_shadow_cases=len(observed), owner_shadow_mismatches=shadow_mismatches, cases=len(reference), app_cases=len(actual), mismatches=mismatches,
                   corpus_sha256=hashlib.sha256(inputs.read_bytes()).hexdigest(),
                   reference_sha256=hashlib.sha256((ref/'pde/ranking.py').read_bytes()).hexdigest())
    write(output/'comparison.json', summary)
    print(json.dumps(summary,indent=2))
    return len(reference) == len(actual) and not mismatches and not shadow_mismatches and not receipt_mismatches


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('reference', type=Path, help='Directory containing pde/ranking.py')
    parser.add_argument('output', type=Path)
    parser.add_argument('--owner-export', type=Path, action='append', default=[], help='Synthetic snapshots and observed menus from masterRankingReader.test.ts')
    parser.add_argument('--http-export', type=Path, action='append', default=[], help='Owner export with synthetic HTTP bodies and captured wire receipts')
    args = parser.parse_args()
    master = args.reference.resolve()
    bundle = next((p for p in master.parents if (p/'baseline_manifest.json').is_file()), None)
    if bundle is None:
        parser.error('Supply the retained discovery package from the extracted combined master.')
    listed = json.loads((bundle/'baseline_manifest.json').read_text())['files']
    for relative in ('pde/__init__.py', 'pde/common.py', 'pde/ranking.py', 'pde/service.py', 'validation/__init__.py', 'validation/oracle.py'):
        source = master/relative
        if hashlib.sha256(source.read_bytes()).hexdigest() != listed.get(source.relative_to(bundle).as_posix()):
            parser.error(f'Reference manifest mismatch for {relative}')
    sys.path.insert(0,str(args.reference.resolve()))
    from validation.oracle import world
    from pde.ranking import rank, score_candidates, eligibility
    from pde.service import DiscoveryService
    from pde.common import PDEError
    sys.exit(0 if compare(args.reference,args.output,args.owner_export,args.http_export) else 1)
