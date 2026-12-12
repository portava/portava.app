"""Replay the captured native catalog through the retained retrieval engine and PDE."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ref, capture = map(Path, sys.argv[1:])
root = next(p for p in ref.parents if (p / 'baseline_manifest.json').is_file())
manifest = json.loads((root / 'baseline_manifest.json').read_text())['files']
for package in (ref / 'retrieval', ref / 'vendor/discovery/pde'):
    for source in package.glob('*.py'):
        if hashlib.sha256(source.read_bytes()).hexdigest() != manifest[source.relative_to(root).as_posix()]:
            raise ValueError(f'Reference manifest mismatch: {source.name}')
sys.path[:0] = [str(ref), str(ref / 'vendor/discovery')]
from retrieval.engine import RetrievalEngine
from retrieval.store import SourceStore
from retrieval.fixtures import seed_offer
from pde.evidence import EvidenceStore
from pde.ranking import rank, score_candidates

data = json.loads(capture.read_text())
cases = {r['name']: r for r in data['cases']}
checks = []


def record_exposures(evidence, row, surface, now):
    # Recreate the qualified distinct counts used by the emerging channel.
    cid = row['candidate_id']
    for n in range(row['evidence']['exposures']):
        actor = f'actor-{n}'
        evidence.register_actor(actor, f'cohort-{n % 4}')
        key = f'{cid}-{n}'
        evidence.record_response(key, actor, 'device', surface, 'fixture',
                                 [dict(candidate_id=cid, recommendation_id=key, position=1)], now-3, now+100)
        evidence.append(key+'-view', actor, 'device', key, 'visible_impression', now-2, now-2)
        if n < row['evidence']['successes']:
            evidence.append(key+'-save', actor, 'device', key, 'save', now-1, now-1)


for surface in ('pulse', 'trip_planning'):
    facts = data['inputs'][surface]
    context = facts['context']
    visits = {v['object_id']: v for v in facts['visits']}
    reviews = {t['id']: t['review_state'] for t in facts['trails']}
    base = {r['candidate_id']: r for r in facts['base']}
    template = next(r for r in base.values() if r['kind'] == 'trail')
    with TemporaryDirectory() as tmp, EvidenceStore(Path(tmp)/'evidence.db') as evidence:
        evidence.register_actor(context['viewer_id'], 'viewer-fixture')
        store = SourceStore(Path(tmp)/'sources.db')
        engine = RetrievalEngine(store, evidence_store=evidence)
        offers = {}

        def add(row, channels):
            refs = seed_offer(store, row, context, channels=channels)
            offers[refs['offer']] = row['candidate_id']

        for cid, row in base.items():
            terms = visits.get(cid, {}).get('terms', {})
            add(row, terms.get('channels', ['nearby','interest','emerging','curated']))
            record_exposures(evidence, row, surface, context['now_s'])

        for stage in ('mixed','bounded','large','large-empty'):
            if stage == 'large':
                for cid, v in visits.items():
                    if cid in base:
                        continue
                    # The DB fixture clones the reviewed single-stop Trail,
                    # varying only identity, quality and owner approval.
                    row = dict(deepcopy(template), candidate_id=cid, trail_id=cid, quality_bp=v['terms']['quality_bp'])
                    if reviews[cid] != 'approved':
                        row.update(visibility='restricted', allowed_viewers=[])
                    add(row, v['terms']['channels'])
            case = cases[surface+'/'+stage]
            batch = engine.run(case['context'], channel_limit=case['channelLimit'], pool_limit=case['poolLimit'])
            examined = [offers[k] for k in batch['guard_refs'] if k in offers]
            assert examined == [r['candidate_id'] for r in case['candidates']], case['name']
            for key in ('examined','truncated_channels','pool_truncated'):
                assert batch['diagnostics'][key] == case['retrieval'][key], (case['name'],key)
            assert batch['status'] == case['retrieval']['status'], case['name']
            checks.append(case['name'])
        store.close()

for case in cases.values():
    ctx, rows = case['context'], case['candidates']
    _, rejected = score_candidates(rows,ctx)
    assert {'result':rank(rows,ctx),'rejections':rejected} == case['shadow'], case['name']
print(json.dumps({'retrieval_cases':checks,'pde_menus_matched':len(cases),'mismatches':0},indent=2))
