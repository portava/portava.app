"""Compare application-issued proposals and read-only Trips outcomes on identical facts."""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

args = argparse.ArgumentParser()
args.add_argument('discovery', type=Path)
args.add_argument('output', type=Path)
args.add_argument('--mounted', type=Path)
args.add_argument('--native', type=Path)
options = args.parse_args()
ref, out = options.discovery.resolve(), options.output.resolve()
api = Path(__file__).resolve().parents[3] / 'artifacts/api-server'
out.mkdir(parents=True, exist_ok=True)
root = next(p for p in ref.parents if (p/'baseline_manifest.json').is_file())
manifest = json.loads((root/'baseline_manifest.json').read_text())['files']
vendored = api/'runtime/trips-handoff'
files = ['pde/__init__.py', 'pde/common.py', 'pde/ranking.py', 'pde/service.py',
         'pde/handoff.py', 'vendor/trips_v1_0_3/planner.py']
for name in files + ['tests/test_handoff.py', 'validation/oracle.py']:
    file = ref/name
    assert hashlib.sha256(file.read_bytes()).hexdigest() == manifest[file.relative_to(root).as_posix()]
    if name in files:
        assert file.read_bytes() == (vendored/name).read_bytes(), name
sys.path.insert(0, str(ref))
from tests.test_handoff import fixture
from pde.common import PDEError
from pde.handoff import evaluate_proposal, make_proposal
from pde.ranking import rank

def verdict(proposal, job):
    try:
        return evaluate_proposal(proposal, [job['candidate']], job['context'], job['scenario'])
    except PDEError as err:
        return {'error': err.code}

def changes(job, case):
    c, x, s = job['candidate'], job['context'], job['scenario']
    activity, peer = s['activities'][0], s['participants'][1]
    if case == 'reprice': c['cost_minor'] += 1
    elif case == 'withdraw-visibility': c.update(visibility='restricted', allowed_viewers=[])
    elif case == 'changed-revision': c['source']['revision'] += 1
    elif case == 'changed-return': x['routes'][c['place_id']]['return_s'] += 1
    elif case in ('before-expiry','exact-expiry','after-expiry'):
        x['now_s'] += {'before-expiry':299,'exact-expiry':300,'after-expiry':301}[case]
    elif case == 'scope': x['session_id'] = 'new-device-session'
    elif case == 'unknown-calendar': peer['calendar_complete'] = False
    elif case == 'missing-recurrence': del peer['recurrence_complete']
    elif case == 'private-conflict':
        peer['commitments'] = [dict(id='private-appointment', place='private-place',
                               start=activity['starts'][0]+1, end=activity['starts'][0]+10)]
    elif case == 'wrong-party': activity['attendees'] = [x['viewer_id'], x['viewer_id']]
    elif case == 'wrong-allocation': activity['costs'][x['viewer_id']]['USD'] += 1
    elif case == 'fare-missing': s['travel'][0]['costs'] = {}
    elif case == 'missed-peer-return': peer['endpoint']['deadline'] = activity['starts'][0]
    elif case == 'changed-firm-return': s['participants'][0]['endpoint']['deadline'] += 1
    elif case == 'refresh-counts': c['evidence']['exposures'] += 1
    s['now'] = x['now_s']

cases, expected = [], []
for surface in ('pulse','trip_planning'):
    cs, ctx, _, scenario = fixture()
    ctx['surface'] = surface
    proposal = make_proposal(rank(cs, ctx), cs[0]['candidate_id'], cs, ctx)
    for mode in ('feasible','reprice','withdraw-visibility','changed-revision','changed-return','before-expiry','exact-expiry','after-expiry',
                 'scope','unknown-calendar','missing-recurrence','private-conflict','wrong-party','wrong-allocation',
                 'fare-missing','missed-peer-return','changed-firm-return','refresh-counts'):
        job = deepcopy(dict(candidate=cs[0], context=ctx, scenario=scenario))
        changes(job, mode)
        label = surface+'/'+mode
        cases.append(dict(name=label, issued=dict(context=ctx,candidates=cs), current=job))
        result = verdict(proposal, job)
        expected.append(dict(name=label, proposal=proposal, result=result))

def save(name, value):
    path = out/name
    path.write_text(json.dumps(value, separators=(',',':'))+'\n')
    return path

inputs = save('handoff-inputs.json', cases)
save('handoff-reference.json', expected)
app = subprocess.run(['node','--import','tsx/esm','src/scripts/replayTripsHandoff.ts',str(inputs)],
                     cwd=api, check=True, stdout=subprocess.PIPE)
observed = json.loads(app.stdout)
save('handoff-application.json', observed)
assert len(expected) == len(observed)
for target, actual in zip(expected, observed):
    assert target == actual, (target['name'],target,actual)
print(len(expected), 'proposal envelopes and complete outcomes matched')
if options.mounted:
    mounted = json.loads(options.mounted.read_text())
    statuses = {None:'FEASIBLE', 'missing-calendar':'NEEDS_INFORMATION',
                'native-commitment':'INFEASIBLE', 'unassigned-recurrence':'NEEDS_INFORMATION', 'separate-payer':'FEASIBLE'}
    if all('label' not in row for row in mounted):
        statuses = {None: 'FEASIBLE'}  # Original P2 receipts, before the Trips owner publisher.
    assert len(mounted) == 2 * len(statuses)
    assert {(row['surface'], row.get('label')) for row in mounted} == {
        (surface, label) for surface in ('pulse', 'trip_planning') for label in statuses}
    for row in mounted:
        job = row['job']
        # Mounted fixtures use the same fixed clock from issue through selection.
        assert job['context']['now_s'] == job['proposal']['issued_s']
        candidates, context = [job['candidate']], job['context']
        original = make_proposal(rank(candidates, context), candidates[0]['candidate_id'], candidates, context)
        assert original == job['proposal'], row['surface']
        assert row['result'] == verdict(original, job)
        expected_status = statuses[row.get('label')]
        assert row['result']['actual_trips_called'] and row['result']['status'] == expected_status
        print(row['surface'], row.get('label', 'initial'), expected_status, 'mounted selection matched the retained evaluator')

if options.native:
    rows = json.loads(options.native.read_text())
    assert len(rows) == 6
    assert {(row['surface'], row['kind']) for row in rows} == {
        (surface, kind) for surface in ('pulse', 'trip_planning') for kind in ('place', 'trail', 'roam')}
    for row in rows:
        job = row['job']
        candidate, ctx = job['candidate'], job['context']
        assert candidate['kind'] == ('outing' if row['kind'] == 'roam' else row['kind'])
        assert ctx['surface'] == row['surface'] and ctx['now_s'] == job['proposal']['issued_s']
        proposal = make_proposal(rank([candidate], ctx), candidate['candidate_id'], [candidate], ctx)
        assert job['proposal'] == proposal
        assert row['result'] == verdict(proposal, job)
        assert row['result']['actual_trips_called'] and row['result']['status'] == 'FEASIBLE'
        print(row['surface'], row['kind'], 'native detail envelope and complete outcome matched')
