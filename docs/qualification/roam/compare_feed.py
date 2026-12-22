"""Export once and replay identical already-authorized candidates in the archive and app."""
import argparse, hashlib, json, random, subprocess, sys
from pathlib import Path
parser = argparse.ArgumentParser()
parser.add_argument("reference", type=Path, help="Directory containing the frozen ranking.py")
parser.add_argument("output", type=Path)
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
app = Path(__file__).resolve().parents[3] / "artifacts/api-server"
source = args.reference.resolve()
sys.dont_write_bytecode=True
sys.path.insert(0,str(source))
from ranking import FeedCard, FeedSignals, feed_slate, feed_score
from roam import PlanningSelection
from surfaces import Viewer

def encode(v):
    return json.dumps(v,ensure_ascii=False,indent=2)+'\n'

context=dict(viewer="traveler",session="s",city="A",trip="t")
selection=dict(**context,selectedAt=90,expiresAt=110)
cases=[]
for seed in range(12):
    rng=random.Random(8021+seed)
    cards=[]
    for i in range(12):
        values=[round(rng.random(),2) for _ in range(6)]
        if seed%4==0:values=[.55]*6
        cards.append(dict(key=['z','a','\ue000','𐀀'][i] if i<4 else f"card-{i}",author=i%4,topic=i%3,
                          signals=dict(zip(('interest','value','affinity','destination','freshness','hide'),values)),
                          newContributor=i%3==0,explorePriority=round(rng.random(),2)))
    for now,c,trial,explore in [(89,context,True,False),(90,context,True,False),(109,context,True,True),
        (110,context,True,True),(100,dict(context,trip="other"),True,False),(100,dict(context,viewer="other"),True,False),
        (100,dict(context,session="other"),True,True),(100,dict(context,city="B"),True,False),(100,context,False,True)]:
        cases.append(dict(context=c,selection=selection,planningTrial=trial,explore=explore,cards=cards,now=now,count=7))
inputs=out/'feed-inputs.json';inputs.write_text(encode(cases))
expected=[]
for sample in json.loads(inputs.read_text()):
    c=sample['context'];s=sample['selection']
    plan=sample['planningTrial'] and PlanningSelection(s['viewer'],s['session'],s['city'],s['selectedAt'],s['expiresAt'],s['trip']).current(Viewer(c['viewer']),c['session'],c['city'],sample['now'],c['trip'])
    rows=[FeedCard(x['key'],FeedSignals(**x['signals']),x['author'],x['topic'],x['newContributor'],x['explorePriority']) for x in sample['cards']]
    expected.append(dict(planning=plan,selected=feed_slate(rows,sample['count'],revised=True,explicit_planning=plan,explore=sample['explore']),
                         scores={x.key:feed_score(x.signals,revised=True,explicit_planning=plan) for x in rows}))
(out/'feed-reference.json').write_text(encode(expected))
result=subprocess.run(['npm','run','--silent','qualify:roam-feed','--',str(inputs)],cwd=app,text=True,capture_output=True,check=True)
observed=json.loads(result.stdout)
(out/'feed-app.json').write_text(encode(observed))
mismatches=[i for i,(a,b) in enumerate(zip(observed,expected,strict=True)) if a!=b]
summary=dict(cases=len(cases),scored=sum(len(c['cards']) for c in cases),ordered_positions=sum(len(x['selected']) for x in expected),
             mismatches=mismatches,inputSha256=hashlib.sha256(inputs.read_bytes()).hexdigest())
print(encode(summary));sys.exit(bool(mismatches))
