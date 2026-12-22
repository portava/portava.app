"""Local solver qualification on the v2 shared-itinerary fixture with explicit connecting legs."""
import argparse
from copy import deepcopy
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys

args = argparse.ArgumentParser()
args.add_argument('itinerary', type=Path)
args.add_argument('output', type=Path)
options = args.parse_args()
root = options.itinerary.resolve()
sys.path.insert(0, str(root))
from itinerary.bootstrap import trips_planner
from itinerary.fixtures import make_scenario, make_spec

app_path = Path(__file__).resolve().parents[3] / 'artifacts/api-server/runtime/trips-handoff/vendor/trips_v1_0_3/planner.py'
master = next(p for p in root.parents if (p / 'baseline_manifest.json').is_file())
manifest = json.loads((master / 'baseline_manifest.json').read_text())['files']
for path in (root/'itinerary/fixtures.py', root/'itinerary/bootstrap.py', Path(trips_planner.__file__)):
    assert sha256(path.read_bytes()).hexdigest() == manifest[path.relative_to(master).as_posix()]
assert app_path.read_bytes() == Path(trips_planner.__file__).read_bytes()
loader = importlib.util.spec_from_file_location('application_trips', app_path)
app_planner = importlib.util.module_from_spec(loader)
loader.loader.exec_module(app_planner)

spec = make_spec()
base = make_scenario(spec)
first, second = spec['stops']
origin = base['participants'][0]['origin']['place']
segments = [(origin, first['place']), (first['place'], second['place']), (second['place'], origin)]
base['travel'] = [r for r in base['travel'] if (r['from'], r['to']) in segments]
selected = [{'id': stop['id'], 'start': stop['start_s']} for stop in spec['stops']]
rows = []
for case, expected in [('reviewed-chain','FEASIBLE'), ('missing-connection','NEEDS_INFORMATION'),
                       ('inter-stop-fare','INFEASIBLE'), ('second-stop-closed','INFEASIBLE'),
                       ('firm-return','INFEASIBLE'), ('payer-without-budget','INFEASIBLE')]:
    scenario = deepcopy(base)
    person = scenario['participants'][1]
    connection = next(r for r in scenario['travel'] if r['person'] == person['id'] and (r['from'],r['to']) == segments[1])
    if case == 'missing-connection':
        scenario['travel'].remove(connection)
        scenario['travel_complete'] = False
    elif case == 'inter-stop-fare':
        connection['costs'][spec['currency']] = person['budget'][spec['currency']] + 1
    elif case == 'second-stop-closed':
        scenario['activities'][1]['open_windows'][0][1] -= 1
    elif case == 'firm-return':
        person['endpoint']['deadline'] = second['end_s'] + spec['route_seconds'] - 1
    elif case == 'payer-without-budget':
        person['budget'][spec['currency']] = 2000
    # Each executable receives an independent copy of the exact same concrete input.
    wire = json.dumps({'scenario':scenario,'selections':selected}, sort_keys=True)
    def evaluate(planner):
        job = json.loads(wire)
        return planner.evaluate(job['scenario'], job['selections'])
    reference, observed = evaluate(trips_planner), evaluate(app_planner)
    assert reference == observed and observed['valid'], (case,reference,observed)
    status = 'NEEDS_INFORMATION' if observed['unknown'] else 'FEASIBLE' if observed['feasible'] else 'INFEASIBLE'
    assert status == expected, (case,status,observed)
    rows.append({'case':case,'input':json.loads(wire),'reference':reference,'application':observed})
    print(case, status)
options.output.write_text(json.dumps(rows, sort_keys=True)+'\n')
