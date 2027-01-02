"""Feed concrete local carrier and processor observations into the v2 ledger projection."""
import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys
from zipfile import ZipFile
from types import SimpleNamespace

cli = argparse.ArgumentParser()
cli.add_argument('master', type=Path)
cli.add_argument('observations', type=Path)
args = cli.parse_args()
root = args.master.resolve()
source = root / 'booking_changes/connected.py'
digest = sha256(source.read_bytes()).hexdigest()
archive = root.with_suffix('.zip')
assert sha256(archive.read_bytes()).hexdigest() == 'f13706f5a564990eb2ac658636465990e09a156eab9bcbd0450d71a1fa7bb6d1'
with ZipFile(archive) as package:
    assert source.read_bytes() == package.read(root.name+'/booking_changes/connected.py')
sys.path.insert(0, str(root))
from booking_changes.connected import BookingChanges

cases = json.loads(args.observations.read_text())
expected = {'void-pending','void-confirmed','active-refunded','different-selection','canceled-refunded'}
assert len(cases) == len(expected)*2
assert {(c['surface'],c['label']) for c in cases} == {(s,l) for s in ('pulse','trip_planning') for l in expected}
for c in cases:
    # These are read-only fixture adapters for the master's existing native-ledger,
    # operation and payment inputs. The app's calculated result is used only below.
    raw = c['provider']
    payment = dict(state='VOIDED' if raw['state']=='canceled' else raw['state'],
                   refunded_minor=raw['refunded'], captured_minor=raw['captured'],
                   encumbered_minor=raw['held']+raw['captured']-raw['refunded'])
    binding = dict(effect_id=c['booking'], payer=c['payer'], currency=c['currency'],
                   binding={'amount_minor':c['original']}, payment_key='fixture-payment')
    with closing(sqlite3.connect(':memory:')) as db:
        db.row_factory = sqlite3.Row
        db.execute('create table ledger(effect_id text,payer text,currency text,amount integer,state text)')
        db.execute('insert into ledger values(?,?,?,?,?)',(c['booking'],c['payer'],c['currency'],c['original'],'COMMITTED'))
        fixture = SimpleNamespace(_trip=SimpleNamespace(db=lambda:db), _payment_rows=lambda:[binding],
            payments=SimpleNamespace(read=lambda _:payment), _operation_for_binding=lambda _:{'cancellation':{} if c['canceled'] else None})
        ledger = BookingChanges._projected_ledger(fixture)
    exposure = sum(r['amount'] for r in ledger)
    credit = sum(r['amount'] for r in ledger if r['effect_id']==c['selected'] and r['original_amount']==c['original'])
    actual = c['result']
    assert (exposure,credit) == (int(actual['known_exposure_minor']),int(actual['selected_credit_minor'])),c
    assert int(actual['remaining_minor']) == c['limit']-c['planned']-actual['reserve_minor']-exposure+credit,c
    print(c['surface'],c['label'],exposure,credit,actual['remaining_minor'])
print(len(cases),'matched; master projection SHA-256',digest)
