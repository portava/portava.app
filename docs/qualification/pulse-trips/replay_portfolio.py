"""Replay the master's beam regression and budget boundaries on identical application inputs."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ref, output = (Path(arg).resolve() for arg in sys.argv[1:])
api = Path(__file__).resolve().parents[3] / 'artifacts/api-server'
root = next(p for p in ref.parents if (p / 'baseline_manifest.json').is_file())
hashes = json.loads((root / 'baseline_manifest.json').read_text())['files']
for path in [ref / 'tests/test_source_review.py', *(ref / 'retrieval').glob('*.py'),
             *(ref / 'vendor/discovery/pde').glob('*.py')]:
    assert hashlib.sha256(path.read_bytes()).hexdigest() == hashes[path.relative_to(root).as_posix()], path
sys.path.insert(0, str(ref))
from tests.test_source_review import BEAM_CASE
from retrieval.engine import RetrievalEngine
from retrieval.fixtures import make_candidate, make_context, seed_offer
from retrieval.store import SourceStore

output.mkdir(parents=True, exist_ok=True)
inputs, expected = [], []


def capture(engine, context, label, budget):
    batch = engine.run(context, budget=budget)
    facts = batch['eligible_candidates']
    inputs.append(dict(name=label, candidates=facts, context=dict(context, routes=batch['all_routes']),
                       budget=budget, verified=[r['id'] for r in batch['scored'] if r['creator_verified']]))
    expected.append(dict(name=label, menu=dict(result=batch['ranked'], rejections={}),
                         ranking_scope=batch['ranking_scope'],
                         ranking_optimal_for_portfolio=batch['ranking_optimal_for_portfolio'],
                         selected_ids=batch['portfolio']['selected_ids'], seed_ids=batch['portfolio']['seed_ids'],
                         portfolio_objective=batch['diagnostics']['portfolio_rank']['objective'],
                         seed_objective=batch['diagnostics']['protected_seed_rank']['objective']))


for surface in ('discovery', 'pulse', 'trip_planning'):
    ctx = make_context(surface=surface, k=8, session_interests=dict(food=10000, culture=10000, nature=10000))
    with TemporaryDirectory() as directory:
        store = SourceStore(Path(directory) / 'source.db')
        engine = RetrievalEngine(store)
        for identity, place, creator, quality, cost, duration, categories in BEAM_CASE:
            seed_offer(store, make_candidate(identity, place_id=place, creator_id=creator, quality_bp=quality,
                       cost_minor=cost, duration_s=duration, categories=categories), ctx)
        capture(engine, ctx, surface + '/48', 48)
        if surface == 'discovery':
            assert expected[-1]['portfolio_objective']['cardinality'] == 7
            assert expected[-1]['menu']['result']['objective'] == dict(cardinality=8, exploration=1, utility_and_coverage_bp=57029)
        for budget in (9, 13, 24):
            capture(engine, ctx, f'{surface}/budget-{budget}', budget)
        store.close()

for size, budget in [(0, 9), (6, 9), (18, 10), (257, 24)]:
    with TemporaryDirectory() as directory:
        store = SourceStore(Path(directory) / 'source.db')
        ctx = make_context(surface='pulse', k=4)
        for i in range(size):
            seed_offer(store, make_candidate(f'item-{i}', creator_id=None if i % 5 == 0 else f'creator-{i%9}',
                       quality_bp=6000 + i%5, categories=[('food','nature','culture')[i%3]]),
                       ctx, creator_verified=i % 2 == 0)
        capture(RetrievalEngine(store), ctx, f'pool-{size}', budget)
        store.close()

def save(name, data):
    path = output / name
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    return path

source = save('portfolio-inputs.json', inputs)
save('portfolio-reference.json', expected)
app = subprocess.run(['node', '--import', 'tsx/esm', 'src/scripts/replayMasterPortfolio.ts', str(source)],
                     cwd=api, stdout=subprocess.PIPE, check=True)
actual = json.loads(app.stdout)
save('portfolio-application.json', actual)
assert len(actual) == len(expected)
for observed, target in zip(actual, expected):
    for key in target:
        assert observed[key] == target[key], (target['name'], key, observed[key], target[key])
    if target['name'].endswith('/48'):
        result = observed['menu']['result']
        assert len(result['items']) == 8
        print(target['name'], observed['ranking_scope'], result['objective'],
              [row['candidate_id'] for row in result['items']])
print(f'{len(expected)} shared-input cases matched. Input SHA-256 {hashlib.sha256(source.read_bytes()).hexdigest()}')
