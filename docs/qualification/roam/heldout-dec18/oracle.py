"""Independent reference model for the held-out Roam journeys.

Written from the prose rules in docs/qualification/roam/*.md, the retained Roam
chapter of the v2 master, the request schemas in routes/roamOutings.ts and the
comments in the Roam migrations. It imports nothing from the product, the v2
reference modules or the earlier harnesses, and no SQL function body was used.

Input syntax, one scenario per "## ID title":
  outing NAME cap= host= [cohosts= place= zone= start= end= req= dec= meet=
         hold= reconfirm= late= wait=]   place= publishes it at that venue,
         otherwise it is dated inside the host's Shared Moment
  trip NAME owner= members= [coord=WHO@SECONDS]
  stop NAME trip= by= covers=OUTING      same venue, half an hour wider
  ACTOR VERB ARGS [key=] [cp=] [expect=STATUS] [lost]
  ! fixture change          at SECONDS   moves the ticks clock
  race ... end              all at once, any serial order is acceptable
  queued SECONDS ... end    sent early, held on the outing row until SECONDS
"approve/offer OUTING WHO N" names a traveler or a trip link as the request.

Output: for each scenario, the parsed steps and every acceptable history
("branches"). A history is one expected result and one full state per step.

Result classes
  ok:X      HTTP 200 whose outcome/state is X
  none      a refusal or a no-op: any 200/403/404/409 and no state change
  denied    403, 404 or 409 and no state change
  NNN       exactly that HTTP status and no state change
A "same" tag means the reply must equal the first reply carrying that tag.
In a state, null means the written rules do not settle the value.
"""
import copy, itertools, json, re, sys
from datetime import datetime, timezone

DEF = dict(start="3600", end="7200", req="2400", dec="3000", meet="4500",
           hold="60", reconfirm="60", late="1", wait="1", zone="UTC", cap="1")
ALL = "ines jude kofi lena mona ada ben cal dee eve kit lou moe kim ciro cleo max".split()
HOLDING = ("held", "reconfirm")
SEATED = ("approved", "checked_in")
LIVE = HOLDING + SEATED + ("pending", "waitlisted")

def ms(text, epoch):
    """Milliseconds from the scenario epoch, or an ISO instant."""
    if re.match(r"^\d{4}-", text):
        at = int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000)
        return {"iso": text, "abs": at}
    return round(float(text) * 1000)

def parse(path):
    out, cur, group = [], None, None
    for raw in open(path):
        line = raw.split("#", 1)[0].strip() if not raw.startswith("## ") else raw.strip()
        if not line: continue
        if line.startswith("## "):
            ident, title = line[3:].split(" ", 1)
            cur = dict(id=ident, title=title, clock="real", epoch=None,
                       outings={}, trips={}, stops={}, steps=[]); out.append(cur); continue
        w = line.split(); kv = dict(x.split("=", 1) for x in w if "=" in x)
        plain = [x for x in w if "=" not in x]
        if w[0] == "clock": cur["clock"] = w[1]
        elif w[0] == "epoch": cur["epoch"] = w[1]
        elif w[0] == "outing":
            o = {**DEF, **kv}
            cur["outings"][w[1]] = dict(
                cap=int(o["cap"]), host=o["host"], place=o.get("place"), zone=o["zone"],
                cohosts=[c for c in o.get("cohosts", "").split(",") if c],
                late=o["late"] == "1", wait=o["wait"] == "1",
                hold=int(o["hold"]), reconfirm=int(o["reconfirm"]),
                **{k: ms(o[k], None) for k in ("start", "end", "req", "dec", "meet")})
        elif w[0] == "trip":
            who, until = (kv["coord"].split("@") + [None])[:2] if "coord" in kv else (None, None)
            cur["trips"][w[1]] = dict(owner=kv["owner"], members=kv["members"].split(","),
                coord=who, until=ms(until, None) if until else None)
        elif w[0] == "stop": cur["stops"][w[1]] = dict(trip=kv["trip"], by=kv["by"], covers=kv["covers"])
        elif w[0] in ("race", "queued"):
            group = dict(kind=w[0], steps=[], mayrefuse="mayrefuse" in w)
            if w[0] == "queued": group["until"] = ms(w[1], None)
        elif w[0] == "end": cur["steps"].append(group); group = None
        elif w[0] == "at": cur["steps"].append(dict(kind="at", at=ms(w[1], None)))
        elif w[0] == "!": cur["steps"].append(dict(kind="fixture", op=w[1], args=w[2:]))
        else:
            step = dict(kind="call", who=w[0], verb=w[1], args=[x for x in plain[2:] if x != "lost"],
                        lost="lost" in plain, **{k: kv[k] for k in ("key", "req", "expect") if k in kv})
            if "cp" in kv: step["cp"] = int(kv["cp"])
            if "meet" in kv: step["meet_ms"] = ms(kv["meet"], None)
            n = sum(len(s.get("steps", [0])) for s in cur["steps"]) + (len(group["steps"]) if group else 0)
            step.setdefault("key", f"auto{n}")
            (group["steps"] if group else cur["steps"]).append(step)
    return out

class World:
    def __init__(self, sc):
        absolute = any(isinstance(o["start"], dict) for o in sc["outings"].values())
        # Absolute-date cases on the real clock are all weeks ahead of any run.
        real_now = int(datetime(2026, 12, 18, tzinfo=timezone.utc).timestamp() * 1000)
        self.t0 = ms(sc["epoch"], None)["abs"] if sc["epoch"] else real_now if absolute else 1_800_000_000_000
        self.t = self.t0
        rel = lambda v: v["abs"] if isinstance(v, dict) else self.t0 + v
        self.o = {}
        for n, d in sc["outings"].items():
            self.o[n] = {**d, "cp": 1, "active": True, "open": True, "started": False, "parties": {},
                         **{k: rel(d[k]) for k in ("start", "end", "req", "dec", "meet")}}
        self.trips = {n: {**d, "members": set(d["members"]), "until": None if d["until"] is None else rel(d["until"])}
                      for n, d in sc["trips"].items()}
        self.stops = {n: {**d, "version": 0} for n, d in sc["stops"].items()}
        self.links, self.jobs, self.receipts = {}, [], {}
        self.blocks, self.lapsed = set(), set()

    # --- shared facts -------------------------------------------------------
    def settle(self):
        for o in self.o.values():
            for p in o["parties"].values():
                if p["state"] in HOLDING and self.t >= p["due"]: p["state"] = "expired"
    def used(self, o): return sum(p["n"] for p in o["parties"].values() if p["state"] in SEATED + HOLDING)
    def free(self, o): return o["cap"] - self.used(o)
    def role(self, o, who):
        return "host" if who == o["host"] else "cohost" if who in o["cohosts"] else "guest"
    def sees(self, o, who):
        if who == o["host"]: return True
        if frozenset((who, o["host"])) in self.blocks: return False
        return bool(o["place"]) or (who in ALL and who not in self.lapsed)
    def overlap(self, a, b): return a["start"] < b["end"] and b["start"] < a["end"]
    def onlink(self, link):
        p = self.o[link["outing"]]["parties"].get(link["booker"])
        return p if p and p["id"] == link["name"] else None
    def agreed(self, link):
        o, party = self.o[link["outing"]], self.onlink(link)
        want = party["cp"] if party and party["state"] == "checked_in" else o["cp"]
        return all(link["yes"].get(p) == want for p in link["people"])
    def current(self, link):
        s = self.stops[link["stop"]]; trip = self.trips[s["trip"]]
        return (s["version"] == link["version"] and not link["retired"] and
                all(p == trip["owner"] or p in trip["members"] for p in link["people"]) and
                all(self.sees(self.o[link["outing"]], p) for p in link["people"]))
    def busy(self, who, o, skip):
        """Any live booking of this traveler in the same hours, alone or in a named party."""
        for other in self.o.values():
            for booker, p in other["parties"].items():
                if p["id"] == skip or p["state"] not in LIVE or not self.overlap(o, other): continue
                if who in (self.links[p["id"]]["people"] if p["id"] in self.links else [booker]): return True
        return False
    def retire(self, link):
        """Closing a named booking retires unsent reviews sharing a traveler and hours."""
        for l in self.links.values():
            if l is not link and not l["sent"] and set(l["people"]) & set(link["people"]) and \
               self.overlap(self.o[l["outing"]], self.o[link["outing"]]): l["retired"] = True

    # --- commands -----------------------------------------------------------
    def call(self, s):
        self.settle()
        fn = getattr(self, "do_" + s["verb"], None) or self.admission
        r = fn(s)
        self.settle()
        if "expect" in s:
            assert r["k"] in ("none", "denied", s["expect"]), (s, r)
            r = {"k": s["expect"]}
        return {"k": "lost"} if s["lost"] else r

    def admission(self, s):
        verb, who, name = s["verb"], s["who"], s["args"][0]
        o, cp = self.o[name], s.get("cp", 1)
        body = json.dumps([verb, s["args"], cp, s.get("req")])
        slot = (name, who, s["key"])
        if not self.sees(o, who): return {"k": "404"}
        manages = verb in ("approve", "offer", "move", "pause", "open", "end", "start",
                           "enable_waitlist", "disable_waitlist", "revoke_cohost")
        if manages and self.role(o, who) == "guest": return {"k": "403"}
        if slot in self.receipts:
            old = self.receipts[slot]
            if old[0] != body: return {"k": "409"}
            return {"k": old[1], "same": "/".join(slot)}
        outcome = self.admit(s, verb, who, name, o, cp)
        if outcome.startswith("ok:"):
            self.receipts[slot] = (body, outcome)
            return {"k": outcome, "same": "/".join(slot)}
        return {"k": outcome}

    def admit(self, s, verb, who, name, o, cp):
        t, parties = self.t, o["parties"]
        if not o["active"] or cp != o["cp"]: return "none"
        mine = parties.get(who)
        if verb in ("request", "waitlist"):
            n = int(s["args"][1])
            if mine and mine["state"] in LIVE: return "none"
            if not o["open"] or t >= min(o["req"], o["meet"], o["end"]) or n > o["cap"]: return "none"
            if o["started"] and not o["late"]: return "none"
            # A named Trips booking protects its travelers' hours from new requests.
            for l in self.links.values():
                p = self.onlink(l)
                if p and p["state"] in LIVE and who in l["people"] and self.overlap(o, self.o[l["outing"]]): return "none"
            if verb == "waitlist":
                if not o["wait"]: return "none"
                parties[who] = dict(id=s["key"], n=n, state="waitlisted", cp=cp); return "ok:waitlisted"
            if n > self.free(o): return "none"
            parties[who] = dict(id=s["key"], n=n, state="pending", cp=cp); return "ok:pending"
        if verb in ("approve", "offer"):
            target, n = s["args"][1], int(s["args"][2])
            link = self.links.get(target)
            booker = link["booker"] if link else target
            p = parties.get(booker)
            if not p or p["n"] != n or p["cp"] != o["cp"] or (link and p["id"] != target): return "none"
            if t >= min(o["dec"], o["meet"], o["end"]) or not o["open"] or (o["started"] and not o["late"]): return "none"
            if not self.sees(o, booker): return "denied"
            if p["state"] != ("pending" if verb == "approve" else "waitlisted"): return "none"
            if link and not (self.current(link) and self.agreed(link)): return "denied"
            if n > self.free(o): return "none"
            if verb == "approve": p["state"] = "approved"; return "ok:approved"
            p.update(state="held", due=min(t + o["hold"] * 1000, o["dec"], o["meet"], o["end"])); return "ok:held"
        if verb == "take_offer":
            if not mine or mine["state"] != "held" or mine["n"] != int(s["args"][1]) or mine["cp"] != cp: return "none"
            if not o["open"] or t >= mine["due"]: return "none"
            mine["state"] = "approved"; return "ok:approved"
        if verb in ("withdraw", "accept_move", "checkin"):
            if not mine or (s.get("req") and mine["id"] != s["req"]) or mine["state"] not in LIVE: return "none"
            link = self.links.get(mine["id"])
            if verb == "withdraw":
                mine["state"] = "withdrawn"
                if link: self.retire(link)
                return "ok:withdrawn"
            if verb == "checkin":
                if mine["state"] != "approved" or not o["started"] or t >= o["meet"] or mine["cp"] != cp: return "none"
                mine["state"] = "checked_in"; return "ok:checked_in"
            if mine["cp"] == o["cp"] or mine["state"] not in ("reconfirm", "pending", "held", "waitlisted"): return "none"
            if link and not (self.current(link) and self.agreed(link)): return "denied"
            mine["cp"] = o["cp"]
            if mine["state"] == "reconfirm": mine["state"] = "approved"
            return "ok:" + mine["state"]
        if verb == "resize":
            old, n = int(s["args"][1]), int(s["args"][2])
            if not mine or mine["state"] != "pending" or mine["n"] != old or mine["cp"] != cp: return "none"
            if not o["open"] or t >= o["req"] or n > self.free(o): return "none"
            mine["n"] = n; return "ok:pending"
        if verb == "move":
            o["cp"] += 1; o["meet"] = self.t0 + s["meet_ms"]
            for p in parties.values():
                if p["state"] == "approved": p.update(state="reconfirm", due=min(t + o["reconfirm"] * 1000, o["meet"], o["end"]))
                elif p["state"] in HOLDING: p["due"] = min(p["due"], o["meet"])
            return "ok:moved"
        if verb == "pause": o["open"] = False; return "ok:paused"
        if verb == "open": o["open"] = True; return "ok:open"
        if verb == "start":
            if t < o["start"]: return "none"
            o["started"] = True; return "ok:started"
        if verb == "end":
            o["active"] = False
            for p in parties.values():
                if p["state"] in LIVE and p["state"] != "checked_in": p["state"] = "closed"
            for l in self.links.values():
                if l["sent"] and l["outing"] == name: self.retire(l)
            return "ok:ended"
        if verb == "revoke_cohost":
            if who != o["host"]: return "denied"
            o["cohosts"] = [c for c in o["cohosts"] if c != s["args"][1]]; return "ok:cohost_removed"
        raise ValueError(verb)

    def do_read(self, s): return {"k": "ok:read" if self.sees(self.o[s["args"][0]], s["who"]) else "404"}
    def do_receipt(self, s):
        old = self.receipts.get((s["args"][0], s["who"], s["args"][1]))
        return {"k": "receipt:" + (old[1][3:] if old else "none")}

    def reach(self, name, who):
        l = self.links.get(name)
        return l if l and who in l["people"] and self.current(l) else None
    def do_read_link(self, s): return {"k": "ok:read" if self.reach(s["args"][0], s["who"]) else "404"}
    def do_propose(self, s):
        name, stop, outing, people = s["args"][0], s["args"][1], s["args"][2], s["args"][3].split(",")
        st, o = self.stops[stop], self.o[outing]; trip = self.trips[st["trip"]]
        crew = trip["members"] | {trip["owner"]}
        ok = (s["who"] in (trip["owner"], st["by"]) and s["who"] in crew and s["who"] in people and
              set(people) <= crew and all(self.sees(o, p) for p in people) and o["active"])
        if not ok: return {"k": "denied"}
        self.links[name] = dict(name=name, stop=stop, outing=outing, people=people, booker=s["who"],
                                version=st["version"], yes={}, sent=False, retired=False)
        return {"k": "ok:link"}
    def do_replace(self, s):
        new, old, people = s["args"]; l = self.links.get(old)
        if not l or l["booker"] != s["who"] or l["sent"] or not self.current(l): return {"k": "denied"}
        r = self.do_propose({**s, "args": [new, l["stop"], l["outing"], people]})
        if r["k"] == "ok:link": l["retired"] = True; self.drop(old)
        return r
    def drop(self, name):
        for j in self.jobs:
            if j["link"] == name and not j["done"]: j["dead"] = True
    def do_consent(self, s):
        l, cp = self.reach(s["args"][0], s["who"]), s.get("cp", 1)
        if not l or cp != self.o[l["outing"]]["cp"]: return {"k": "denied"}
        l["yes"][s["who"]] = cp; return {"k": "ok:link"}
    def do_revoke(self, s):
        l = self.reach(s["args"][0], s["who"])
        if not l: return {"k": "denied"}
        l["yes"].pop(s["who"], None); self.drop(l["name"]); return {"k": "ok:link"}
    def send(self, l):
        o = self.o[l["outing"]]; n = len(l["people"])
        if l["sent"]: return True
        if not (self.current(l) and self.agreed(l)) or any(self.busy(p, o, l["name"]) for p in l["people"]): return False
        if not o["active"] or not o["open"] or self.t >= min(o["req"], o["meet"], o["end"]) or n > self.free(o): return False
        if o["started"] and not o["late"]: return False
        l["sent"] = True
        o["parties"][l["booker"]] = dict(id=l["name"], n=n, state="pending", cp=o["cp"])
        return True
    def do_submit(self, s):
        l = self.reach(s["args"][0], s["who"])
        if not l: return {"k": "denied"}
        if l["booker"] != s["who"]: return {"k": "403"}
        return {"k": "ok:link", "same": "receipt/" + l["name"]} if self.send(l) else {"k": "denied"}
    def do_withdraw_link(self, s):
        # Only the booker owns the admission record. Another attendee cannot withdraw it.
        return {"k": "none"}
    def do_dispatch(self, s):
        l = self.reach(s["args"][0], s["who"])
        if not l or l["booker"] != s["who"] or not self.agreed(l): return {"k": "denied"}
        trip = self.trips[self.stops[l["stop"]]["trip"]]
        if not trip["coord"] or self.t >= trip["until"]: return {"k": "denied"}
        live = [j for j in self.jobs if j["link"] == l["name"] and not j["dead"]]
        if not live:
            live = [dict(link=l["name"], n=len(self.jobs), dead=False, done=False, lease=-1, who=trip["coord"])]
            self.jobs += live
        return {"k": "ok:dispatch", "same": f"dispatch/{l['name']}/{live[0]['n']}"}
    def do_worker(self, s):
        mode = s["args"][0] if s["args"] else ""
        due = [j for j in self.jobs if not j["done"] and j["who"] == s["who"] and j["lease"] <= self.t]
        if not due: return {"k": "worker:idle"}
        j = due[0]; l = self.links[j["link"]]
        trip = self.trips[self.stops[l["stop"]]["trip"]]
        if mode == "killed_early": j["lease"] = self.t + 600_000; return {"k": "killed"}
        if not l["sent"] and (j["dead"] or self.t >= trip["until"] or not self.send(l)):
            j["done"] = j["dead"] = True; return {"k": "worker:refused"}
        if mode == "killed": j["lease"] = self.t + 600_000; return {"k": "killed"}
        j["done"] = True; return {"k": "worker:submitted"}

    def fixture(self, op, a):
        self.settle()
        if op == "block": self.blocks.add(frozenset(a))
        elif op == "unblock": self.blocks.discard(frozenset(a))
        elif op == "unmember": self.lapsed.add(a[0])
        elif op == "member": self.lapsed.discard(a[0])
        elif op == "bump": self.stops[a[0]]["version"] += 1
        elif op == "tripjoin": self.trips[a[0]]["members"].add(a[1])
        elif op == "tripleave":
            self.trips[a[0]]["members"].discard(a[1])
            for l in self.links.values():
                if self.stops[l["stop"]]["trip"] == a[0] and a[1] in l["people"]:
                    l["yes"].pop(a[1], None); self.drop(l["name"])
        else: raise ValueError(op)

    def state(self):
        self.settle(); out = dict(outings={}, links={}, calendar={})
        for n, o in self.o.items():
            live = o["active"] and self.t < o["end"]
            rows = {}
            for who, p in o["parties"].items():
                st = p["state"]
                if not self.sees(o, who): rows[who] = "hidden"
                elif (not live and st not in ("checked_in", "closed", "withdrawn")) or \
                     (st in ("pending", "waitlisted") and self.t >= min(o["dec"], o["meet"])): rows[who] = None
                else: rows[who] = [st, p["n"] if st in LIVE else None]
            out["outings"][n] = dict(remaining=self.free(o) if live else None, checkpoint=o["cp"], parties=rows)
        people = set()
        for n, l in self.links.items():
            out["links"][n] = 1 if l["sent"] else 0
            trip = self.trips[self.stops[l["stop"]]["trip"]]
            people |= set(l["people"]) | trip["members"] | {trip["owner"]}
        for who in sorted(people):
            out["calendar"][who] = sorted(n for n, l in self.links.items() if who in l["people"] and
                (p := self.onlink(l)) and p["state"] in SEATED and self.o[l["outing"]]["active"] and
                self.t < self.o[l["outing"]]["end"] and self.current(l) and self.agreed(l))
        return out

def histories(world, steps):
    if not steps: return [[]]
    s, rest, found = steps[0], steps[1:], []
    def go(w, results):
        head = dict(results=results, state=w.state())
        for tail in histories(w, rest):
            if [head] + tail not in found: found.append([head] + tail)
    if s["kind"] == "race":
        for order in itertools.permutations(range(len(s["steps"]))):
            for spurious in [()] + ([(i,) for i in order] if s["mayrefuse"] else []):
                w, res = copy.deepcopy(world), [None] * len(order)
                for i in order: res[i] = {"k": "denied"} if i in spurious else w.call(s["steps"][i])
                go(w, res)
        return found
    w = copy.deepcopy(world); res = []
    if s["kind"] == "at": w.t = w.t0 + s["at"]
    elif s["kind"] == "fixture": w.fixture(s["op"], s["args"])
    elif s["kind"] == "queued": w.t = w.t0 + s["until"]; res = [w.call(x) for x in s["steps"]]
    else: res = [w.call(s)]
    go(w, res)
    return found

def main():
    src, dst = sys.argv[1:3]
    scenarios = parse(src)
    for sc in scenarios: sc["branches"] = histories(World(sc), sc["steps"])
    json.dump(scenarios, open(dst, "w"), separators=(",", ":"), sort_keys=True)
    print(len(scenarios), "scenarios", sum(len(s["steps"]) for s in scenarios), "steps",
          {s["id"]: len(s["branches"]) for s in scenarios if len(s["branches"]) > 1})

if __name__ == "__main__": main()
