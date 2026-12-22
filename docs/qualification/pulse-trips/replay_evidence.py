"""Compare a synthetic app evidence transcript to the retained v2 evidence store."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ref, capture = map(Path, sys.argv[1:])
root = next(p for p in ref.parents if (p / 'baseline_manifest.json').is_file())
manifest = json.loads((root / 'baseline_manifest.json').read_text())['files']
for name in ('__init__.py', 'common.py', 'evidence.py', 'ranking.py'):
    path = ref / 'pde' / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != manifest[str(path.relative_to(root))]:
        raise ValueError('Reference manifest mismatch')
sys.path.insert(0, str(ref))
from pde.evidence import EvidenceStore
from pde.common import PDEError

def verify_signals(transcript):
    from pde.ranking import rank
    event, clock = transcript['event'], transcript['now']
    checkpoints = {}
    with TemporaryDirectory() as tmp, EvidenceStore(Path(tmp)/'signals.sqlite') as store:
        for row in transcript['script']:
            if 'register' in row:
                store.register_actor(row['register'], row['community'], row['qualified'])
            elif 'surface' in row:
                store.record_response(row['receipt'], row['actor'], row['device'], row['surface'],
                                      'legacy-events', [dict(recommendation_id=row['receipt'], candidate_id=event,
                                                            position=1)], row['issued'], row['expires'])
            elif 'kind' in row:
                result = store.append(row['receipt']+'/'+row['kind'], row['actor'], row['device'],
                                      row['receipt'], row['kind'], row['occurred'], row['received'])
                assert result['status']=='accepted'
            else:
                label = row['label']
                reference = store.signals([event], row['when'], row['period'])[event]
                assert reference==row['actual'] and label not in checkpoints, (label,reference,row['actual'])
                checkpoints[label] = reference
        assert list(checkpoints)==[
            'no inferred history','same person twice across surfaces','one community','two communities',
            'one second before late receipt','third community at first receipt','repetition does not refresh first success',
            'cross-split save counts in full window only','oldest second and earlier impression',
            'private hide never counts as success','one second horizon','odd horizon','breadth and unequal windows',
            'current disqualification','restored original community','seven day clock']
        signal = store.signals([event],clock)[event]
        menus = transcript['menus']
        assert len(menus)==2 and {m['surface'] for m in menus}=={'pulse','trip_planning'}
        for result in menus:
            snapshot = result['snapshot']
            candidate, = snapshot['candidates']
            ctx = snapshot['context']
            assert ctx['surface']==result['surface'] and ctx['now_s']==clock
            assert candidate['candidate_id']==event and candidate['evidence']==signal
            expected = rank([dict(candidate,evidence=signal)],ctx)
            assert result['menu']==expected and expected['items'][0]['features']['trend']==signal['trend_bp']
    print(json.dumps(dict(checkpoints=checkpoints, matched_menus=len(menus),mismatches=0),indent=2))


count = 0
cases = json.loads(capture.read_text())
if isinstance(cases,dict):
    verify_signals(cases)
    sys.exit(0)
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
