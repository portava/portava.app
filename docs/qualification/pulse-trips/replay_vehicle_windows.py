"""Check the common-pickup boundary against an explicit v2 transport activity.

Run with the combined master's vendor/itinerary directory. These are synthetic
regression cases, independent of the adapter's interval algorithm. Each job is
constructed once. Every quoted second is checked with the retained evaluator.
"""
import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import sys

cli = argparse.ArgumentParser()
cli.add_argument('itinerary', type=Path)
cli.add_argument('--packaged', action='store_true')
args = cli.parse_args()
api = Path(__file__).resolve().parents[3] / 'artifacts/api-server'
worker = (api/'dist' if args.packaged else api) / 'runtime/trips-handoff'
fixture = json.loads((api/'src/test/fixtures/trailThreeStopDeparture.json').read_text())
sys.path.insert(0, str(args.itinerary.resolve()))
from itinerary.bootstrap import trips_planner
planner = Path(trips_planner.__file__).read_bytes()
assert sha256(planner).hexdigest() == '27c3ed8988d0c1fec8aadf42259eef8a10f78bd7bf1e812ebec50724e281609f'
assert planner == (worker/'vendor/trips_v1_0_3/planner.py').read_bytes()
sys.path.insert(0, str(worker))
from whole_trail import evaluate_whole_trail, replan_reviewed_trail


def shared_ride(job, now):
    """A required vehicle with every allowed departure as an explicit start.

    Isolate the first pickup. All subsequent stops and return legs are fixed
    feasible controls in the original job. Only the actual riders take this leg.
    """
    b, leg = job['binding'], job['legs'][0]
    first = b['stops'][0]
    people = []
    for p in job['people']:
        if p['id'] not in job['attendees']:
            continue
        f = p['facts']
        people.append(dict(id=p['id'], calendar_complete=True, recurrence_complete=True,
                           origin=dict(place=b['origin'], ready_at=f['ready_at'], confirmed=True),
                           endpoint=dict(place=first['place'], deadline=first['start'], prep=0, access={}),
                           commitments=f['commitments'] + p['calendar']['commitments'],
                           budget={'USD': f['budget_minor']}, reserve={'USD': f['reserve_minor']},
                           goals=f['goals'], walk_limit=f['walk_limit'], modes=f['modes']))
    starts = list(range(leg['depart_from'], leg['depart_until']))
    activity = dict(id='pickup', place=b['origin'], end_place=first['place'], duration=leg['seconds'],
                    transport_mode=leg['mode'], starts=starts, attendees=job['attendees'],
                    walking={p['id']:leg['walking'] for p in people}, price={'USD':leg['fare']},
                    costs={}, capacity_required=True, capacity=leg['party'], required=True,
                    valid_until=leg['until'], open_windows=[[now,first['start']]])
    return dict(id='pickup-window', now=now, horizon=[now,first['start']], participants=people,
                travel=[], travel_complete=True, activities=[activity]), starts


counts = Counter()
for lower, upper, finish, appointment, prep in product(range(88,92), range(92,96), range(88,96), range(208,216), [0,1]):
    job = deepcopy(fixture['job'])
    now = fixture['now']
    a, b = job['people'][:2]
    binding = job['binding']
    ready, first = binding['ready'], binding['stops'][0]
    job['legs'][0].update(depart_from=ready+lower, depart_until=ready+upper)
    a['calendar']['commitments'].append(dict(id='before', place=binding['origin'], start=ready, end=ready+finish))
    b['facts']['commitments'].append(dict(id='after', place=first['place'], start=ready+appointment,
                                         end=first['start'], prep=prep))
    scenario, slots = shared_ride(job, now)
    outcomes = [trips_planner.evaluate(scenario, [dict(id='pickup', start=t)]) for t in slots]
    assert all(r['valid'] and not r['unknown'] for r in outcomes), outcomes
    expected = 'FEASIBLE' if any(r['feasible'] for r in outcomes) else 'INFEASIBLE'
    review = evaluate_whole_trail(job, now)
    replan = replan_reviewed_trail(job, now)
    assert review['status'] == expected, (lower, upper, finish, appointment, prep, expected, review)
    assert replan['status'] in ({'OPTIMAL', 'FEASIBLE'} if expected == 'FEASIBLE' else {'INFEASIBLE'}), replan
    if expected == 'INFEASIBLE':
        assert replan['certificate'] is None
    counts[expected] += 1
    counts['starts'] += len(slots)
assert counts['FEASIBLE'] > 0 and counts['INFEASIBLE'] > 0
print(json.dumps(dict(counts=counts, packaged=args.packaged, planner_sha256=sha256(planner).hexdigest())))
