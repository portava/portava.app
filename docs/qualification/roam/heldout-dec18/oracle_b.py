"""Second-batch reference model: the frozen model with three corrected readings.

1. A party joins the waitlist only when it does not fit (contract text in the
   mobile client: "Places are available. You can request them now.").
2. A finished outing reports every party as ended. The stored check-in is kept.
3. Closing a booking retires unsent reviews at the same stop only, and ending an
   outing does so for checked-in parties.
The corrections were learned from batch one, whose frozen files are unchanged.
"""
import sys, oracle

class World(oracle.World):
    def admit(self, s, verb, who, name, o, cp):
        if verb == "waitlist" and int(s["args"][1]) <= self.free(o): return "none"
        kept = [l for l in self.links.values() if l["sent"] and l["outing"] == name] if verb == "end" else []
        before = {l["name"]: self.onlink(l) and self.onlink(l)["state"] for l in kept}
        self.keep = {n for n, st in before.items() if st == "checked_in"} if verb == "end" else None
        r = super().admit(s, verb, who, name, o, cp)
        if r == "ok:ended":
            for p in o["parties"].values():
                if p["state"] == "checked_in": p["state"] = "closed"
        return r
    keep = None
    def retire(self, link):
        if self.keep is not None and link["name"] not in self.keep: return
        for l in self.links.values():
            if l is not link and not l["sent"] and l["stop"] == link["stop"] and set(l["people"]) & set(link["people"]) and \
               self.overlap(self.o[l["outing"]], self.o[link["outing"]]): l["retired"] = True

if __name__ == "__main__":
    oracle.World = World
    oracle.main()
