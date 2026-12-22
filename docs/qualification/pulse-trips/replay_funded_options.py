"""Compare shadow search to exhaustive exact calls on v2's selection-specific host."""
import argparse
from fractions import Fraction
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

cli = argparse.ArgumentParser()
cli.add_argument('master', type=Path)
cli.add_argument('observations', type=Path)
cli.add_argument('--linked', type=Path, nargs=4, help='Exact and over-budget Pulse and Trips/Plan observations')
args = cli.parse_args()
root = args.master.resolve()
archive = root.with_suffix('.zip')
assert sha256(archive.read_bytes()).hexdigest() == 'f13706f5a564990eb2ac658636465990e09a156eab9bcbd0450d71a1fa7bb6d1'
host_dir = root / 'vendor/itinerary/vendor/retrieval/vendor/integration/vendor/core/coordination_sandbox'
runtime = Path(__file__).resolve().parents[3] / 'artifacts/api-server/runtime/trips-handoff'
with ZipFile(archive) as package:
    for path in [host_dir/'core/host.py', *(host_dir/'vendor/trips_v1_0_3').glob('*.py')]:
        assert path.read_bytes() == package.read(root.name+'/'+path.relative_to(root).as_posix())
sys.path[:0] = [str(host_dir), str(runtime)]
from core.host import group_fixture, CoordinationError, evaluate
from whole_trail import build_scenario


def replay(row, directory, linked=False):
    job, snapshot, now = row['job'], row['snapshot'], row['now']
    # Use the identical base route and gross prices. Never call the application's
    # funding transform, optional solver or comparison verifier to set expectations.
    scenario, fixed = build_scenario(job, now)
    scenario['baseline'] = fixed
    visits = snapshot['visits']
    credit, = snapshot['credits']
    payer = credit['payer']
    if linked:
        visit, = visits
        assert visit['source_key'] == 'pde:'+visit['id'] and visit['source_receipt'] == 'museum-afternoon'
        assert credit['receipt'] == 'original-invoice' and credit['line'] == 3
        assert credit['quote'] == visit['quote'] and credit['start'] == visit['starts'][0]
        assert scenario['activities'][0]['end_place'] == visit['place']
        assert scenario['activities'][0]['starts'][0] + scenario['activities'][0]['duration'] == credit['start']
        amount = 150
    else:
        assert [v['id'] for v in visits] == ['A', 'B']
        amount = 60
    assert credit['id'] == visits[0]['id'] and credit['amount'] == snapshot['exposure'][payer]['USD'] == amount
    assert visits[0]['costs'] == {payer: {'USD': amount}}
    host, proposal, seed = group_fixture(directory, people=(payer,), amount=amount, allowance=500 if linked else 100, reserve=20)
    assert host.owners.apply(proposal['proposal_id'], payer, 'original', now=2)['current_ready']
    person = next(p for p in scenario['participants'] if p['id'] == payer)
    host.owners.set_allowance(payer, 'USD', person['budget']['USD'], person['reserve']['USD'])
    visits[0]['owner_refs'] = seed['activities'][0]['owner_refs']
    scenario['activities'].extend(visits)
    host.put_scenario(scenario, 'trip-food')
    try:
        host.load_scenario(scenario['id'], 'trip-food', now)
    except CoordinationError as exc:
        assert exc.code == 'SELECTION_ACCOUNTING_ADAPTER_REQUIRED'
    else:
        raise AssertionError('Unexpected change to the reference optional-search boundary')

    valid = []
    for size in range(len(visits)+1):
        for subset in combinations(visits, size):
            choices = fixed + [dict(id=v['id'], start=v['starts'][0]) for v in subset]
            world = host.load_scenario(scenario['id'], 'trip-food', now, selections=choices)
            result = evaluate(world, choices)
            assert result['valid'] and not result['unknown']
            if result['feasible']:
                valid.append((Fraction(*result['mean']), [v['id'] for v in subset]))
    # In these fixtures goal coverage strictly improves with each extra visit.
    # There is one best feasible subset, or no feasible selection.
    best = [ids for mean, ids in valid if mean == max(score for score, _ in valid)]
    assert len(best) <= 1
    actual = row['result']
    assert actual['complete'] and actual['status'] == ('OPTIMAL' if best else 'INFEASIBLE')
    assert actual['optional'] == (best[0] if best else [])
    if linked:
        assert (person['budget']['USD'], person['reserve']['USD']) == (1100, 100)
        assert job['legs'][0]['fare'] in (590, 591)
        assert actual['optional'] == ([visits[0]['id']] if job['legs'][0]['fare'] == 590 else [])
        assert actual['status'] == ('OPTIMAL' if job['legs'][0]['fare'] == 590 else 'INFEASIBLE')
    print(snapshot['scope']['surface'], person['budget']['USD'], actual['status'], actual['optional'])


records = json.loads(args.observations.read_text())
assert len(records) == 10 and {r['snapshot']['scope']['surface'] for r in records} == {'pulse','trip_planning'}
for record in records:
    with TemporaryDirectory() as tmp:
        replay(record, tmp)
print('PASS: 10 app comparisons matched 40 concrete v2 evaluations')

if args.linked:
    linked_records = [json.loads(p.read_text()) for p in args.linked]
    assert {(r['snapshot']['scope']['surface'], r['job']['legs'][0]['fare']) for r in linked_records} == {
        (surface, fare) for surface in ('pulse', 'trip_planning') for fare in (590, 591)}
    for record in linked_records:
        with TemporaryDirectory() as tmp:
            replay(record, tmp, linked=True)
    print('PASS: four linked booking comparisons matched eight concrete v2 evaluations')
