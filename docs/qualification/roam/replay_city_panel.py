"""Replay the fitted v2 city picker against the app's concrete three-outing snapshot."""
import json
from pathlib import Path
import sys

reference = Path(sys.argv[1])
sys.path.insert(0, str(reference))
sys.path.insert(0, str(reference / "next_evaluation/experiments"))
from candidate import DisplayLedger, rank
from city_model import choose_city, components

items = json.load(sys.stdin)
model = json.loads((reference / "history/city_model.json").read_text())
venues = {item["id"]: item["venue"] for item in items}
values = {item["id"]: item["scores"][:3] for item in items}
rows = []
for i, item in enumerate(items):
    q, m, d, a = item["scores"]
    # All three share a venue, start, requested party of two and public context.
    peers = [v for k, v in values.items() if k != item["id"]]
    prior = [sum(v[j] for v in peers) / len(peers) for j in range(3)]
    span = item["end"] - item["start"]
    clamp = lambda seconds: max(0., min(1., seconds / span))
    meet, decision, now = item["meet"], item["decision"], item["now"]
    rows.append((item["id"], (q,m,d,a,1,1,0,0,clamp(meet-now),clamp(decision-now),
        clamp(meet-max(now,decision)),.25,1,1,0,*prior,*prior,.5,.5,1-i/len(items))))
order = rank(rows,model,2,variant="combined",venues=venues,values=values,now=0,ledger=DisplayLedger(),original_rank=choose_city)
print(json.dumps({"selected":order,"modelUtilities":{key:components(x,model)["estimated_useful"] for key,x in rows}}))
