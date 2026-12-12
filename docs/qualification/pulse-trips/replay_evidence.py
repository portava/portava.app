"""Compare a synthetic app evidence transcript to the retained v2 evidence store."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ref, capture = map(Path, sys.argv[1:])
root = next(p for p in ref.parents if (p / 'baseline_manifest.json').is_file())
manifest = json.loads((root / 'baseline_manifest.json').read_text())['files']
for name in ('__init__.py', 'common.py', 'evidence.py'):
    path = ref / 'pde' / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != manifest[str(path.relative_to(root))]:
        raise ValueError('Reference manifest mismatch')
sys.path.insert(0, str(ref))
from pde.evidence import EvidenceStore
from pde.common import PDEError

count = 0
cases = json.loads(capture.read_text())
assert {c['surface'] for c in cases} == {'pulse', 'trip_planning'}
for case in cases:
    with TemporaryDirectory() as tmp, EvidenceStore(Path(tmp)/'evidence.sqlite') as store:
        for actor in {row['actor'] for row in case['rows']}:
            store.register_actor(actor, 'fixture-community')
        items = [dict(recommendation_id=item, candidate_id=item, position=i)
                 for i, item in enumerate(case['items'], 1)]
        store.record_response(case['response'], case['actor'], case['device'], case['surface'],
                              'legacy-events', items, case['issued'], case['expires'])
        for row in case['rows']:
            try:
                result = store.append(row['item']+'/'+row['kind'], row['actor'], row['device'],
                                      row['item'], row['kind'], row['at'], case['received'])['status']
            except PDEError as e:
                result = {'VISIBLE_EXPOSURE_REQUIRED': 'visible_required', 'EVENT_BEFORE_SERVE': 'expired',
                          'EXPIRED_EXPOSURE': 'expired', 'UNKNOWN_RECOMMENDATION': 'refused',
                          'EXPOSURE_BINDING_MISMATCH': 'refused'}.get(e.code, e.code)
            if row['status'] != result:
                raise ValueError((case['surface'], row, result))
            count += 1
        assert store.hidden_for(case['actor']) == [case['items'][1]]
print(json.dumps({'surfaces': len(cases), 'actions_matched': count, 'mismatches': 0}))
