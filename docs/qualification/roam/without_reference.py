"""What verify_seats.py --without-reference uses in place of the reserved Roam reference.

Nothing in this file comes from the reference. The city model is made up. The calculations are the harness's
own, written from the rules that migrations 4233, 4236, 4238 and 4252 and seat-allocation.md publish. They show
that the app keeps the published rules. They cannot show that those rules are the ones of the reference.
"""
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
import sys

FIELDS = ["query_match", "moment_match", "evidence", "alignment", "scored_source", "known_alignment",
          "verified_place_match", "verified_other_place", "meeting_window", "decision_window", "post_decision_window",
          "party_size", "published_venue", "same_public_peer", "other_public_peer", "same_query", "same_moment",
          "same_evidence", "other_query", "other_moment", "other_evidence", "relative_query", "relative_moment",
          "fallback_priority"]


def made_up_head(width, first):
    """Every mean, scale and weight differs from its neighbours, so a shifted index changes the result."""
    return {"mean": [round(.3 + .02 * i, 2) for i in range(width)],
            "scale": [round(.2 + .01 * i, 2) for i in range(width)],
            "theta": [((7 * i + first) % 11 - 5) / 10 for i in range(width + 1)]}


def made_up_model():
    """The two used heads put the three outings of the exercise in an order that neither their scores nor their times give."""
    groups = [f"{has}:{place}:0:1:{same}:{other}" for has in (0, 1) for place in (0, 1) for same in (0, 1) for other in (0, 1)]
    model = {"name": "made-up model of verify_seats.py --without-reference, fitted to nothing",
             "schema": "public-citywide-randomized-1", "status": "fit", "fields": FIELDS,
             "counts": {"eligible_exposures": 40 * len(groups), "confirmed_yes": 200, "confirmed_no_after_completion": 240},
             "support": {group: 40 for group in groups},
             "heads": {"completion": made_up_head(15, 5), "response": made_up_head(21, 1), "yes_given_response": made_up_head(21, 6)}}
    payload = json.dumps(model, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    return model | {"sha256": hashlib.sha256(payload.encode()).hexdigest()}


def head(h, features):
    """4238, roam_city_head: the logistic function of the weighted, standardized features."""
    total = math.fsum([h["theta"][0], *(w * (x - m) / s for w, x, m, s in
                                        zip(h["theta"][1:], features, h["mean"], h["scale"], strict=True))])
    return 1 / (1 + math.exp(-max(-700., min(700., total))))


def design(x):
    """4238, the two feature lists of `scored`, from one named row."""
    q, m, d, has = x["query_match"], x["moment_match"], x["evidence"], x["scored_source"]
    peers = [x["published_venue"], x["same_public_peer"], x["other_public_peer"]]
    relative = [x["relative_query"], x["relative_moment"]]
    completion = [x["party_size"], x["meeting_window"], x["decision_window"], x["post_decision_window"],
                  min(x["meeting_window"], .30), min(x["decision_window"], .20), has, q, m, d, *peers, *relative]
    answer = [has, x["known_alignment"], q, m, d, x["alignment"], abs(q - m), (q - .5) * (m - .5), *peers,
              x["same_query"], x["same_moment"], x["same_evidence"], x["other_query"], x["other_moment"], x["other_evidence"],
              *relative, (q - x["same_query"]) * has, (m - x["same_moment"]) * has]
    return completion, answer


def heads(model):
    row = dict(zip(FIELDS, (.31, .44, .57, .62, 1, 1, 0, 0, .83, .64, .19, .25, 1, 1, 0, .36, .47, .52, .41, .58, .66, .475, .445, 0), strict=True))
    completion, answer = design(row)
    return [completion, answer, head(model["heads"]["completion"], completion) * head(model["heads"]["yes_given_response"], answer)]


def panel(model, items):
    """4238, roam_ranked_city_panel for a party of two, nothing displayed before and no availability hint."""
    clamp = lambda value: max(0., min(1., value))
    worth = {}
    for item in items:
        q, m, d, a = item["scores"]
        others = [other for other in items if other["id"] != item["id"]]
        same = [other for other in others if other["venue"] == item["venue"]]
        away = [other for other in others if other["venue"] != item["venue"]]
        def prior(group, i):
            overall = sum(o["scores"][i] for o in others) / len(others) if others else .5
            return (sum(o["scores"][i] for o in group) + overall) / (len(group) + 1)
        near, far = [prior(same, i) for i in range(3)], [prior(away, i) for i in range(3)]
        span, now = item["end"] - item["start"], item["now"]
        row = dict(zip(FIELDS, (q, m, d, .5 if a is None else a, 1, int(a is not None), 0, 0, clamp((item["meet"] - now) / span),
                                clamp((item["decision"] - now) / span), clamp((item["meet"] - max(now, item["decision"])) / span),
                                .25, 1, int(bool(same)), int(bool(away)), *near, *far,
                                (1 + near[0] - far[0]) / 2, (1 + near[1] - far[1]) / 2, 0), strict=True))
        completion, answer = design(row)
        worth[item["id"]] = head(model["heads"]["completion"], completion) * head(model["heads"]["yes_given_response"], answer)
    return {"selected": sorted(worth, key=lambda key: (-worth[key], key))[:2], "ownUtilities": worth}


def arrival(bounds):
    """4236, last call: the later of the decision and the end of the priority time, plus the venue's minimum, is
    before the cutoff. Seconds from the moment of asking: 3 to decide, priority until 11, cutoff at 371."""
    return [max(0 + 3, 11) + max(0, least) < 371 for least in bounds]


def media(samples):
    """No page and no migration publishes the score, so only the shape of the answer is checked."""
    for sample in samples:
        lanes = [sample["result"][lane] for lane in ("direct", "related")]
        shown = sorted(row["asset"] for lane in lanes for row in lane)
        if shown != sorted(card["asset"] for card in sample["input"]["cards"]):
            raise ValueError("A reviewed card is missing or in both lanes")
        for lane in lanes:
            if not all(0 <= row["score"] <= 1 for row in lane) or lane != sorted(lane, key=lambda row: (-row["score"], row["asset"])):
                raise ValueError("A lane is not in the order of its own scores")
    return "Every reviewed card was in one lane, in the order of the app's own scores. The scores were not compared."


class Outing:
    """The seat rules of seat-allocation.md and 4233 for one outing: who holds places and what each step answers."""
    ACTIVE = ("pending", "waitlisted", "held", "reconfirm")

    def __init__(self, host, terms):
        self.hosts, self.terms, self.parties = {host, *terms["cohosts"]}, terms, {}
        self.revision, self.started, self.open, self.active = 1, False, True, True
        self.waitlist, self.meet = terms["waitlistEnabled"], epoch(terms["meetUntil"])

    def remaining(self, now):
        used = sum(p["party"] for p in self.parties.values() if p["state"] in ("approved", "checked_in")
                   or p["state"] in ("held", "reconfirm") and now < p["until"])
        return self.terms["capacity"] - used if self.active else 0

    def host_step(self, op, c, now):
        if op == "move":
            until = epoch(c["meetUntil"])
            if not now < until <= epoch(self.terms["endsAt"]): return "invalid_meeting_time"
            self.meet, self.revision = until, self.revision + 1
            for p in self.parties.values():
                if p["state"] == "approved": p.update(state="reconfirm", until=min(now + self.terms["reconfirmSeconds"], until))
                elif p["state"] in self.ACTIVE: p["until"] = min(p["until"], until)
            return "moved"
        if op == "end":
            self.active = False
            return "ended"
        if op == "start":
            if self.started or now < epoch(self.terms["startsAt"]): return "unavailable"
            self.started = True
            return "started"
        if op in ("pause", "open"):
            self.open = op == "open"
            return "open" if self.open else "paused"
        self.waitlist = op == "enable_waitlist"
        return "waitlist_enabled" if self.waitlist else "waitlist_disabled"

    def step(self, actor, c, now):
        op, person, places = c["action"], c.get("bookerId", actor), c.get("party")
        host_only = op in ("approve", "offer", "move", "end", "start", "pause", "open", "enable_waitlist", "disable_waitlist")
        if host_only != (actor in self.hosts): raise ValueError(f"{op} is not a step of this person")
        p, free = self.parties.get(person), self.remaining(now)
        joining = self.open and (not self.started or now < epoch(self.terms["startsAt"]) or self.terms["allowLate"])
        last = min(epoch(self.terms["decisionUntil"]), self.meet)
        live = p and (p["state"] in ("approved", "checked_in") or p["state"] in self.ACTIVE and now < p["until"])
        if op == "withdraw":
            if not p or p["id"] != c["requestId"]: return "request_changed"
            if not live: return "no_active_request"
            p["state"] = "withdrawn"
            return "withdrawn"
        if c["checkpoint"] != self.revision: return "refresh_checkpoint"
        if host_only and op not in ("approve", "offer"): return self.host_step(op, c, now)
        if op in ("request", "waitlist"):
            if live and p["revision"] != self.revision: return "refresh_checkpoint"
            if live: return p["state"] if p["party"] == places else "party_mismatch"
            if not joining or now >= min(epoch(self.terms["requestUntil"]), self.meet): return "joining_closed"
            if places > free and not self.waitlist: return "full"
            if (op == "request") != (places <= free): return "waitlist" if op == "request" else "request"
            state = "pending" if op == "request" else "waitlisted"
            self.parties[person] = {"id": c["key"], "party": places, "state": state, "revision": self.revision, "until": last}
            return state
        if not p or p["id"] != c["requestId"]: return "request_changed"
        if op == "accept_move":
            if p["state"] not in self.ACTIVE or now >= p["until"]: return "no_active_change"
            if p["revision"] == self.revision: return "already_current"
            p.update(revision=self.revision, state="approved" if p["state"] == "reconfirm" else p["state"])
            return p["state"]
        if p["revision"] != self.revision: return "traveler_must_confirm_change"
        if op == "checkin":
            if p["state"] != "checked_in" and not (self.started and p["state"] == "approved" and now < self.meet): return "unavailable"
            p["state"] = "checked_in"
            return "checked_in"
        if op == "resize":
            if p["state"] != "pending" or now >= p["until"]: return "no_pending_request"
            if p["party"] != c["expectedParty"]: return "party_mismatch"
            if not joining or now >= min(epoch(self.terms["requestUntil"]), last): return "joining_closed"
            if places > free: return "full"
            p["party"] = places
            return "pending"
        if not joining or now >= min(last, p["until"]): return "approval_closed"
        if p["party"] != places: return "party_mismatch"
        if p["state"] != {"approve": "pending", "offer": "waitlisted", "take_offer": "held"}[op]: return "unavailable"
        if op != "take_offer" and places > free: return "full"
        if op == "offer": p.update(state="held", until=min(last, now + self.terms["holdSeconds"]))
        else: p["state"] = "approved"
        return p["state"]


def epoch(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def not_run(comparison):
    print(json.dumps({"notRun": comparison, "why": "needs the reserved reference"}, separators=(",", ":")), flush=True)


def own(result, rule):
    print(json.dumps({"ownCalculation": result, "from": rule, "reference": False}), flush=True)


def traces(folder):
    read = lambda name: json.loads((folder / name).read_text())

    not_run("Following order against surfaces.next_page (compare_discovery.py)")
    case = read("discovery-comparison.json")
    order = sorted(case["facts"], key=lambda row: (-row["released"], row["id"]))
    frozen = [row for row in order if row["author"] in case["initialFollows"] and row["audience"] == "public"]
    for trace in case["traces"]:
        first, later = frozen[:trace["limit"]], frozen[trace["limit"]:]
        kept = [row for row in later if row["author"] in case["currentFollows"] and row["id"] != case["private"]]
        if [row["id"] for row in first + kept] != trace["ids"]:
            raise ValueError("Following is not newest first, then by id, without what was withdrawn")
    own(f"Following: {len(order)} posts, all {len(case['traces'])} ordered traces matched", "4252, roam_discovery_ids")

    not_run("place order against surfaces.surface_list (compare_discovery.py)")
    place = read("place-comparison.json")
    if sorted(place["ids"]) != sorted(row["id"] for row in place["facts"]):
        raise ValueError("A place observation is missing or repeated")

    not_run("Home ranking against ranking.feed_slate (compare_discovery.py)")
    home = read("home-ranking-comparison.json")
    alike = {json.dumps([row["author"], row["topic"], row["new_contributor"], row["explore_priority"],
                         row["signals"] | {"interest": None}], sort_keys=True) for row in home["facts"]}
    if len(alike) != 1:
        raise ValueError("The Home fixture must differ in interest only")
    if home["ids"] != [row["key"] for row in sorted(home["facts"], key=lambda row: (-row["signals"]["interest"], row["key"]))]:
        raise ValueError("Home does not put the higher interest first when everything else is equal")
    own(f"Home: {len(home['ids'])} posts that differ in interest only came highest first, then by id", "the fixture; the weights were not compared")

    not_run("seat decisions against live.submit and live.occupied (replay_native_seats.py)")
    trace = read("native-seat-trace.json")
    outing = Outing(trace["host"], trace["terms"])
    for i, step in enumerate(trace["steps"], 1):
        now = epoch(step["recordedAt"])
        outcome = outing.step(step["actor"], step["command"], now)
        result = {"outcome": outcome, "remaining": outing.remaining(now), "checkpoint": outing.revision}
        if result != step["app"]:
            raise AssertionError(f"Step {i}, {step['command']['action']}: own calculation {result}, app {step['app']}")
    own(f"Seats: outcome, remaining places and checkpoint matched in all {len(trace['steps'])} steps", "4233 and seat-allocation.md")


if __name__ == "__main__":
    what, argument = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    if what == "model":
        made_up = made_up_model()
        Path(argument).write_text(json.dumps(made_up, indent=1) + "\n")
        print(made_up["sha256"])
    elif what == "traces":
        traces(Path(argument))
    elif what == "arrival":
        print(json.dumps(arrival(json.loads(argument))))
    elif what == "media":
        print(media(json.load(sys.stdin)))
    else:
        loaded = json.loads(Path(argument).read_text())
        print(json.dumps(heads(loaded) if what == "heads" else panel(loaded, json.load(sys.stdin))))
