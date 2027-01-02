"""Deterministic, finite-model shared itinerary reference. Standard library only.

This module proposes schedules. It never authorizes a booking or a payment.
See MODEL_CONTRACT.md for the deliberately bounded input and proof semantics.
"""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from fractions import Fraction
from hashlib import sha256
import json
import re
from zoneinfo import ZoneInfo

VERSION = "1.0.3"
POLICY_VERSION = "trips-goal-coverage-1"
MAX_ROUTE_EXPANSIONS = 100_000
MAX_ROUTE_LABELS = 1024


class Invalid(ValueError):
    pass


class RouteLimit(Exception):
    pass


def fingerprint(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                             ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def local_to_epoch(local_iso, iana_zone, fold=None):
    """Interpret a wall clock only when it maps to one explicitly chosen instant."""
    local = datetime.fromisoformat(local_iso)
    if local.tzinfo is not None or local.microsecond:
        raise ValueError("Use a naive local timestamp with whole seconds")
    if fold is not None and (type(fold) is not int or fold not in (0, 1)):
        raise ValueError("fold must be 0 or 1")
    zone = ZoneInfo(iana_zone)
    candidates = {}
    for f in (0, 1):
        aware = local.replace(tzinfo=zone, fold=f)
        utc = aware.astimezone(timezone.utc)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            candidates[f] = int(utc.timestamp())
    if not candidates:
        raise ValueError("Nonexistent local time")
    instants = set(candidates.values())
    if len(instants) > 1:
        if fold is None:
            raise ValueError("Ambiguous local time requires fold")
        return candidates[fold]
    return next(iter(instants))


def _int(value, name, minimum=None):
    if type(value) is not int or (minimum is not None and value < minimum):
        raise Invalid(f"INVALID_INTEGER:{name}")
    if abs(value) > 10**15:
        raise Invalid(f"INTEGER_LIMIT:{name}")
    return value


def _str(value, name):
    if not isinstance(value, str) or not value or len(value) > 256:
        raise Invalid(f"INVALID_STRING:{name}")
    return value


def _bool(value, name):
    if type(value) is not bool:
        raise Invalid(f"INVALID_BOOLEAN:{name}")
    return value


def _dict(value, name):
    if not isinstance(value, dict):
        raise Invalid(f"INVALID_OBJECT:{name}")
    return value


def _list(value, name, maximum=None):
    if not isinstance(value, list) or (maximum is not None and len(value) > maximum):
        raise Invalid(f"INVALID_LIST:{name}")
    return value


def _names(value, name, nonempty=False):
    result = _list(value, name)
    for x in result:
        _str(x, name)
    if len(result) != len(set(result)) or (nonempty and not result):
        raise Invalid(f"DUPLICATE_OR_EMPTY:{name}")
    return sorted(result)


def _money(value, name):
    result = _dict(value, name)
    for currency, amount in result.items():
        if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
            raise Invalid(f"INVALID_CURRENCY:{name}")
        _int(amount, name, 0)
    return dict(sorted(result.items()))


def _access(value, name):
    result = _dict(value, name)
    for key, state in result.items():
        _str(key, name)
        if state not in ("yes", "no", "unknown"):
            raise Invalid(f"INVALID_ACCESS:{name}")
    return result


def _fraction(value, name):
    if not isinstance(value, str) or len(value) > 64:
        raise Invalid(f"INVALID_FRACTION:{name}")
    try:
        number = Fraction(value)
    except (ValueError, ZeroDivisionError):
        raise Invalid(f"INVALID_FRACTION:{name}") from None
    if not 0 <= number <= 1:
        raise Invalid(f"INVALID_FRACTION:{name}")
    return number


def _norm(raw):
    _dict(raw, "scenario")
    try:
        fingerprint(raw)
    except (TypeError, ValueError, OverflowError):
        raise Invalid("NON_JSON_OR_NONFINITE_INPUT") from None
    s = deepcopy(raw)
    s["id"] = _str(s.get("id"), "id")
    s["now"] = _int(s.get("now"), "now")
    h = _list(s.get("horizon"), "horizon")
    if len(h) != 2:
        raise Invalid("INVALID_HORIZON")
    lo, hi = (_int(v, "horizon") for v in h)
    if not lo <= s["now"] <= hi or lo >= hi:
        raise Invalid("INVALID_HORIZON")
    s["travel_complete"] = _bool(s.get("travel_complete", False), "travel_complete")
    people = _list(s.get("participants"), "participants", 16)
    if not people:
        raise Invalid("EMPTY_GROUP")
    pmap = {}
    context = []
    for p in people:
        _dict(p, "participant")
        pid = _str(p.get("id"), "participant.id")
        if pid in pmap:
            raise Invalid("DUPLICATE_PARTICIPANT")
        pmap[pid] = p
        for key, default in (("calendar_complete", False), ("recurrence_complete", True)):
            p[key] = _bool(p.get(key, default), key)
            if not p[key]:
                context.append(f"INCOMPLETE_{key.upper()}:{pid}")
        origin = _dict(p.get("origin"), "origin")
        _str(origin.get("place"), "origin.place")
        ready = _int(origin.get("ready_at"), "origin.ready_at")
        if not s["now"] <= ready <= hi:
            raise Invalid("ORIGIN_OUTSIDE_HORIZON")
        origin["confirmed"] = _bool(origin.get("confirmed", False), "origin.confirmed")
        if not origin["confirmed"]:
            context.append(f"ORIGIN_UNCONFIRMED:{pid}")
        endpoint = _dict(p.get("endpoint"), "endpoint")
        _str(endpoint.get("place"), "endpoint.place")
        deadline = _int(endpoint.get("deadline"), "endpoint.deadline")
        endpoint["prep"] = _int(endpoint.get("prep", 0), "endpoint.prep", 0)
        endpoint["access"] = _access(endpoint.get("access", {}), "endpoint.access")
        if not ready <= deadline <= hi:
            raise Invalid("ENDPOINT_OUTSIDE_HORIZON")
        p["budget"] = _money(p.get("budget", {}), "budget")
        p["reserve"] = _money(p.get("reserve", {}), "reserve")
        p["walk_limit"] = _int(p.get("walk_limit"), "walk_limit", 0)
        p["modes"] = _names(p.get("modes", ["walk"]), "modes", True)
        p["requirements"] = _names(p.get("requirements", []), "requirements")
        goals = _dict(p.get("goals"), "goals")
        if not goals or len(goals) > 32:
            raise Invalid("INVALID_GOALS")
        total = 0
        for gid, g in goals.items():
            _str(gid, "goal.id")
            _dict(g, "goal")
            _int(g.get("target"), "goal.target", 1)
            total += _int(g.get("weight"), "goal.weight", 0)
        if total == 0:
            raise Invalid("ZERO_GOAL_WEIGHT")
        commitments = _list(p.get("commitments", []), "commitments", 128)
        ids = set()
        for c in commitments:
            _dict(c, "commitment")
            cid = _str(c.get("id"), "commitment.id")
            if cid in ids:
                raise Invalid("DUPLICATE_COMMITMENT")
            ids.add(cid)
            start, end = _int(c.get("start"), "commitment.start"), _int(c.get("end"), "commitment.end")
            if start >= end:
                raise Invalid("INVALID_COMMITMENT_INTERVAL")
            _str(c.get("place"), "commitment.place")
            c["end_place"] = _str(c.get("end_place", c["place"]), "commitment.end_place")
            c["prep"] = _int(c.get("prep", 0), "commitment.prep", 0)
            c["walking"] = _int(c.get("walking", 0), "commitment.walking", 0)
            default_travel = end-start if c["end_place"]!=c["place"] else 0
            c["travel_seconds"] = _int(c.get("travel_seconds", default_travel), "commitment.travel_seconds", 0)
            if c["travel_seconds"]>end-start:
                raise Invalid("INVALID_COMMITMENT_TRAVEL")
            c["access"] = _access(c.get("access", {}), "commitment.access")
            c["in_progress"] = _bool(c.get("in_progress", False), "in_progress")
            if start < ready < end and not (c["in_progress"] and c["place"] == origin["place"]):
                context.append(f"COMMITMENT_RECONCILIATION:{pid}:{cid}")
        p["commitments"] = sorted(commitments, key=lambda c: (c["start"], c["id"]))
    s["participants"] = sorted(people, key=lambda p: p["id"])
    s["_pmap"] = pmap
    activities = _list(s.get("activities"), "activities", 24)
    amap = {}
    for a in activities:
        _dict(a, "activity")
        aid = _str(a.get("id"), "activity.id")
        if aid in amap:
            raise Invalid("DUPLICATE_ACTIVITY")
        amap[aid] = a
        a["source_key"] = _str(a.get("source_key", aid), "source_key")
        starts = _list(a.get("starts"), "starts", 16)
        if not starts or any(type(t) is not int for t in starts) or len(starts) != len(set(starts)):
            raise Invalid("INVALID_STARTS")
        for t in starts:
            _int(t, "start")
        a["starts"] = sorted(starts)
        _int(a.get("duration"), "duration", 1)
        _str(a.get("place"), "activity.place")
        a["end_place"] = _str(a.get("end_place", a["place"]), "activity.end_place")
        if a.get("transport_mode") is not None:
            _str(a["transport_mode"], "activity.transport_mode")
        default_travel = a["duration"] if a.get("transport_mode") is not None or a["end_place"]!=a["place"] else 0
        a["travel_seconds"] = _int(a.get("travel_seconds", default_travel), "activity.travel_seconds", 0)
        if a["travel_seconds"]>a["duration"]:
            raise Invalid("INVALID_ACTIVITY_TRAVEL")
        a["attendees"] = _names(a.get("attendees"), "attendees", True)
        if not set(a["attendees"]) <= pmap.keys():
            raise Invalid("UNKNOWN_ATTENDEE")
        a["price"] = _money(a.get("price", {}), "price")
        a["costs"] = _dict(a.get("costs", {}), "costs")
        totals = {}
        for pid, money in a["costs"].items():
            if pid not in pmap:
                raise Invalid("UNKNOWN_PAYER")
            a["costs"][pid] = _money(money, "allocation")
            for currency, amount in money.items():
                totals[currency] = totals.get(currency, 0) + amount
        if {k:v for k,v in totals.items() if v} != {k:v for k,v in a["price"].items() if v}:
            raise Invalid("PRICE_ALLOCATION_MISMATCH")
        a["walking"] = _dict(a.get("walking", {}), "walking")
        for pid, metres in a["walking"].items():
            if pid not in a["attendees"]:
                raise Invalid("WALKING_NONATTENDEE")
            _int(metres, "activity.walking", 0)
        a["coverage"] = _dict(a.get("coverage", {}), "coverage")
        for pid, values in a["coverage"].items():
            if pid not in a["attendees"]:
                raise Invalid("COVERAGE_NONATTENDEE")
            _dict(values, "coverage.person")
            for gid, value in values.items():
                if gid not in pmap[pid]["goals"]:
                    raise Invalid("UNKNOWN_COVERAGE_GOAL")
                _int(value, "coverage", 0)
        a["access"] = _access(a.get("access", {}), "activity.access")
        a["open_windows"] = _list(a.get("open_windows", [h]), "open_windows", 128)
        for window in a["open_windows"]:
            _list(window, "open_window")
            if len(window) != 2:
                raise Invalid("INVALID_OPEN_WINDOW")
            if _int(window[0], "open") >= _int(window[1], "close"):
                raise Invalid("INVALID_OPEN_WINDOW")
        a["required"] = _bool(a.get("required", False), "required")
        a["requires"] = _names(a.get("requires", []), "requires")
        a["capacity_required"] = _bool(a.get("capacity_required", False), "capacity_required")
        if a.get("capacity") is not None:
            _int(a["capacity"], "capacity", 0)
        if a.get("valid_until") is not None:
            _int(a["valid_until"], "activity.valid_until")
    for a in activities:
        if not set(a["requires"]) <= amap.keys() or a["id"] in a["requires"]:
            raise Invalid("INVALID_PREREQUISITE")
    s["activities"] = sorted(activities, key=lambda a: a["id"])
    s["_amap"] = amap
    travel = _list(s.get("travel"), "travel", 512)
    route_ids = set()
    route_index = {}
    for r in travel:
        _dict(r, "route")
        rid = _str(r.get("id"), "route.id")
        if rid in route_ids:
            raise Invalid("DUPLICATE_ROUTE")
        route_ids.add(rid)
        if r.get("person") not in pmap:
            raise Invalid("UNKNOWN_ROUTE_PERSON")
        _str(r.get("from"), "route.from")
        _str(r.get("to"), "route.to")
        if _int(r.get("depart_from"), "depart_from") >= _int(r.get("depart_until"), "depart_until"):
            raise Invalid("INVALID_DEPARTURE_WINDOW")
        _int(r.get("duration"), "route.duration", 0)
        r["walking"] = _int(r.get("walking", 0), "route.walking", 0)
        r["costs"] = _money(r.get("costs", {}), "route.costs")
        r["mode"] = _str(r.get("mode", "walk"), "route.mode")
        r["access"] = _access(r.get("access", {}), "route.access")
        if r.get("valid_until") is not None:
            _int(r["valid_until"], "route.valid_until")
        route_index.setdefault((r["person"], r["from"], r["to"]), []).append(r)
    s["travel"] = sorted(travel, key=lambda r:r["id"])
    s["_route_index"] = {key: sorted(values, key=lambda r:r["id"]) for key, values in route_index.items()}
    policy = _dict(s.get("policy", {}), "policy")
    for key, default in (("epsilon", "1/20"), ("material_gain", "1/20"), ("change_penalty", "1/100")):
        policy[key] = _fraction(policy.get(key, default), key)
    policy["mode"] = policy.get("mode", "maintain")
    if policy["mode"] not in ("optimize", "maintain", "repair"):
        raise Invalid("INVALID_MODE")
    s["policy"] = policy
    baseline = s.get("baseline")
    if baseline is not None:
        _list(baseline, "baseline", 24)
        seen = set()
        for choice in baseline:
            _dict(choice, "baseline.choice")
            aid = _str(choice.get("id"), "baseline.id")
            if aid in seen:
                raise Invalid("DUPLICATE_BASELINE")
            seen.add(aid)
            _int(choice.get("start"), "baseline.start")
    s["baseline"] = baseline
    s["_context"] = context
    return s


def _pair(x):
    return [x.numerator, x.denominator]


def _selection_key(selections):
    return tuple(sorted((x["id"], x["start"]) for x in selections))


def _disruption(s, choices):
    old = {x["id"]: x["start"] for x in (s["baseline"] or [])}
    new = {x["id"]: x["start"] for x in choices}
    return sum(old.get(key) != new.get(key) for key in old.keys() | new.keys())


def _within(costs, budget):
    return all(amount <= budget.get(currency, 0) for currency, amount in costs.items())


def _sum_money(*parts):
    result = {}
    for part in parts:
        for currency, amount in part.items():
            result[currency] = result.get(currency, 0) + amount
    return result


def _access_check(requirements, evidence):
    bad = [name for name in requirements if evidence.get(name) == "no"]
    missing = [name for name in requirements if evidence.get(name) not in ("yes", "no")]
    return bad, missing


def _failed(reasons, unknown=False, valid=True):
    return {"valid":valid, "feasible":False, "unknown":unknown, "reasons":sorted(set(reasons))}


def _route_options(s, p, before, after):
    origin, earliest = before
    dest, start, prep = after
    if origin == dest:
        if earliest + prep <= start:
            return [{"id":"same-place", "depart":earliest, "arrive":earliest,
                     "duration":0,"walking":0,"costs":{}}], False
        return [], False
    candidates = s["_route_index"].get((p["id"], origin, dest), [])
    unknown = not s["travel_complete"]
    options = []
    for r in candidates:
        if r["mode"] not in p["modes"]:
            continue
        bad, missing = _access_check(p["requirements"], r["access"])
        if bad:
            continue
        if missing or (r.get("valid_until") is not None and r["valid_until"] <= s["now"]):
            unknown = True
            continue
        depart = max(earliest, r["depart_from"])
        arrival = depart + r["duration"]
        if depart >= r["depart_until"] or arrival + prep > start:
            continue
        options.append({"id":r["id"],"depart":depart,"arrive":arrival,
                        "duration":r["duration"],"walking":r["walking"],"costs":r["costs"]})
    return options, unknown


def _route_path(s, p, events, initial_cost, initial_walk):
    if not _within(initial_cost, p["budget"]) or initial_walk > p["walk_limit"]:
        return None, False, "RESOURCE_LIMIT"
    # label = (travel, walking, costs, route rows). A fixed schedule resets every
    # next departure to the prior event's fixed end; route arrival is not state.
    labels = [(0, initial_walk, initial_cost, [])]
    before = (p["origin"]["place"], p["origin"]["ready_at"])
    endpoint = {"place":p["endpoint"]["place"], "end_place":p["endpoint"]["place"],
                "start":p["endpoint"]["deadline"], "end":p["endpoint"]["deadline"],
                "prep":p["endpoint"]["prep"], "id":"endpoint"}
    expansions = 0
    any_unknown = False
    currencies = sorted(set(p["budget"]) | set(initial_cost) |
                        {c for r in s["travel"] if r["person"]==p["id"] for c in r["costs"]})
    def vector(label):
        return (label[0], label[1], *(label[2].get(c,0) for c in currencies))
    def tie(label):
        return tuple((r["id"],r["depart"]) for r in label[3])
    for event in [*events, endpoint]:
        choices, unknown = _route_options(s, p, before, (event["place"], event["start"], event["prep"]))
        any_unknown |= unknown
        if not choices:
            return None, any_unknown, "ROUTE_UNVERIFIED" if any_unknown else "NO_FEASIBLE_ROUTE"
        next_labels = []
        for old in labels:
            for r in choices:
                expansions += 1
                if expansions > MAX_ROUTE_EXPANSIONS:
                    raise RouteLimit()
                cost = _sum_money(old[2], r["costs"])
                walk = old[1] + r["walking"]
                if walk > p["walk_limit"] or not _within(cost, p["budget"]):
                    continue
                label = (old[0]+r["duration"], walk, cost,
                         [*old[3], {**r,"from":before[0],"to":event["place"],"before":event["id"]}])
                v = vector(label)
                dominated = False
                remove = []
                for ix, other in enumerate(next_labels):
                    ov = vector(other)
                    if all(a<=b for a,b in zip(ov,v)) and (ov!=v or tie(other)<=tie(label)):
                        dominated = True
                        break
                    if all(a<=b for a,b in zip(v,ov)) and (v!=ov or tie(label)<tie(other)):
                        remove.append(ix)
                if not dominated:
                    for ix in reversed(remove):
                        next_labels.pop(ix)
                    next_labels.append(label)
                    if len(next_labels)>MAX_ROUTE_LABELS:
                        raise RouteLimit()
        if not next_labels:
            return None, any_unknown, "RESOURCE_LIMIT"
        labels = next_labels
        before = (event["end_place"],event["end"])
    winner = min(labels, key=lambda label:(vector(label), tie(label)))
    return winner, False, ""


def _evaluate(s, selections):
    if s["_context"]:
        return _failed(s["_context"], True)
    try:
        _list(selections, "selections", 24)
        selected = {}
        for choice in selections:
            _dict(choice, "choice")
            aid = _str(choice.get("id"), "choice.id")
            start = _int(choice.get("start"), "choice.start")
            if aid in selected or aid not in s["_amap"]:
                raise Invalid("UNKNOWN_OR_DUPLICATE_SELECTION")
            selected[aid] = start
    except Invalid as exc:
        return _failed([str(exc)], valid=False)
    reasons = []
    unknown = False
    sources = set()
    selected_activities = []
    for a in s["activities"]:
        aid = a["id"]
        if aid not in selected:
            if a["required"]:
                reasons.append(f"REQUIRED_ACTIVITY:{aid}")
            continue
        start, end = selected[aid], selected[aid]+a["duration"]
        if start not in a["starts"] or start < max(s["now"],s["horizon"][0]) or end>s["horizon"][1]:
            reasons.append(f"INVALID_ACTIVITY_TIME:{aid}")
        if not any(o<=start and end<=c for o,c in a["open_windows"]):
            reasons.append(f"CLOSED_WINDOW:{aid}")
        if a["source_key"] in sources:
            reasons.append(f"DUPLICATE_SOURCE:{aid}")
        sources.add(a["source_key"])
        for req in a["requires"]:
            if req not in selected or selected[req]+s["_amap"][req]["duration"]>start:
                reasons.append(f"PREREQUISITE:{aid}:{req}")
        capacity = a.get("capacity")
        if a["capacity_required"] and capacity is None:
            reasons.append(f"CAPACITY_UNKNOWN:{aid}")
            unknown = True
        if capacity is not None and capacity<len(a["attendees"]):
            reasons.append(f"CAPACITY_EXCEEDED:{aid}")
        if a.get("valid_until") is not None and a["valid_until"]<=s["now"]:
            reasons.append(f"ACTIVITY_EVIDENCE_EXPIRED:{aid}")
            unknown = True
        for pid in a["attendees"]:
            if a["end_place"]!=a["place"] and a.get("transport_mode") is None:
                reasons.append(f"ACTIVITY_TRANSPORT_UNKNOWN:{aid}")
                unknown = True
            if a.get("transport_mode") is not None and a["transport_mode"] not in s["_pmap"][pid]["modes"]:
                reasons.append(f"ACTIVITY_MODE_DENIED:{aid}:{pid}")
            bad, missing = _access_check(s["_pmap"][pid]["requirements"],a["access"])
            if bad:
                reasons.append(f"ACCESS_DENIED:{aid}:{pid}")
            if missing:
                reasons.append(f"ACCESS_UNKNOWN:{aid}:{pid}")
                unknown = True
        selected_activities.append(a)
    if reasons:
        return _failed(reasons,unknown)
    utilities = {}
    all_routes = {}
    all_costs = {}
    all_walking = {}
    total_travel = sum(a["travel_seconds"]*len(a["attendees"]) for a in selected_activities)
    for p in s["participants"]:
        pid = p["id"]
        bad_endpoint, missing_endpoint = _access_check(p["requirements"],p["endpoint"]["access"])
        if bad_endpoint:
            return _failed([f"ENDPOINT_ACCESS_DENIED:{pid}"])
        if missing_endpoint:
            return _failed([f"ENDPOINT_ACCESS_UNKNOWN:{pid}"], True)
        origin_ready = p["origin"]["ready_at"]
        events = []
        coverage = {gid:0 for gid in p["goals"]}
        cost = dict(p["reserve"])
        walking = 0
        for c in p["commitments"]:
            if c["end"]<=origin_ready:
                continue
            event = dict(c)
            event["id"] = "commitment:"+c["id"]
            if event["start"]<origin_ready:
                event["start"] = origin_ready
                event["prep"] = 0
            bad,missing = _access_check(p["requirements"],c["access"])
            if bad:
                return _failed([f"COMMITMENT_ACCESS_DENIED:{pid}:{c['id']}"])
            if missing:
                return _failed([f"COMMITMENT_ACCESS_UNKNOWN:{pid}:{c['id']}"],True)
            walking += c["walking"]
            total_travel += min(c["travel_seconds"],c["end"]-max(c["start"],origin_ready))
            events.append(event)
        for a in selected_activities:
            cost = _sum_money(cost, a["costs"].get(pid,{}))
            if pid not in a["attendees"]:
                continue
            walking += a["walking"].get(pid,0)
            for gid, value in a["coverage"].get(pid,{}).items():
                coverage[gid] += value
            events.append({"id":a["id"],"start":selected[a["id"]],
                           "end":selected[a["id"]]+a["duration"],
                           "place":a["place"],"end_place":a["end_place"],"prep":0})
        events.sort(key=lambda e:(e["start"],e["end"],e["id"]))
        for left,right in zip(events,events[1:]):
            if left["end"]>right["start"]:
                return _failed([f"OVERLAP:{pid}:{left['id']}:{right['id']}"])
        try:
            route, route_unknown, reason = _route_path(s,p,events,cost,walking)
        except RouteLimit:
            return _failed([f"RESOURCE_SEARCH_LIMIT:{pid}"], True)
        if route is None:
            return _failed([f"{reason}:{pid}"],route_unknown)
        total_travel += route[0]
        all_walking[pid] = route[1]
        all_costs[pid] = dict(sorted(route[2].items()))
        all_routes[pid] = route[3]
        numerator = sum((g["weight"]*min(Fraction(1),Fraction(coverage[gid],g["target"]))
                         for gid,g in p["goals"].items()), Fraction(0))
        utilities[pid] = numerator/sum(g["weight"] for g in p["goals"].values())
    minimum = min(utilities.values())
    mean = sum(utilities.values(),Fraction(0))/len(utilities)
    return {"valid":True,"feasible":True,"unknown":False,"reasons":[],
            "utilities":{pid:_pair(u) for pid,u in sorted(utilities.items())},
            "minimum":_pair(minimum),"mean":_pair(mean),
            "disruption":_disruption(s,selections),"travel":total_travel,
            "costs":all_costs,"walking":all_walking,"routes":all_routes}


def evaluate(scenario, selections):
    try:
        s = _norm(scenario)
    except (Invalid, TypeError, KeyError) as exc:
        return _failed([str(exc)],valid=False)
    return _evaluate(s,selections)


def _quality(item):
    selections, result = item
    return (-Fraction(*result["mean"]), result["disruption"], result["travel"], _selection_key(selections))


def solve(scenario, node_limit=200000):
    base_output = {"version":VERSION,"policy_version":POLICY_VERSION}
    try:
        _int(node_limit,"node_limit",1)
        s = _norm(scenario)
    except (Invalid, TypeError, KeyError) as exc:
        return {**base_output,"status":"INVALID","reasons":[str(exc)],"selections":[]}
    digest = fingerprint(scenario)
    base_output["input_digest"] = digest
    if s["_context"]:
        return {**base_output,"status":"NEEDS_INFORMATION","reasons":s["_context"],"selections":[]}
    baseline_result = None
    baseline = s["baseline"]
    if baseline is not None:
        baseline_result = _evaluate(s, baseline)
    mode = s["policy"]["mode"]
    if mode=="maintain" and baseline is not None and not baseline_result["feasible"]:
        mode = "repair"
    base_output["effective_mode"] = mode
    frontier = []
    min_disruption = None
    nodes = 0
    evaluated = 0
    truncated = False
    evaluation_incomplete = False
    unknown_reasons = set()
    rejected = set()
    def allowed(selections,result):
        if mode!="maintain" or baseline_result is None or not baseline_result["feasible"]:
            return True
        if _selection_key(selections)==_selection_key(baseline):
            return True
        if any(Fraction(*result["utilities"][pid]) < Fraction(*baseline_result["utilities"][pid])
               for pid in result["utilities"]):
            return False
        delta = Fraction(*result["mean"])-Fraction(*baseline_result["mean"])
        return delta >= s["policy"]["material_gain"] + s["policy"]["change_penalty"]*result["disruption"]
    def record(selections,result):
        nonlocal frontier,min_disruption
        if not allowed(selections,result):
            return
        if mode=="repair":
            d=result["disruption"]
            if min_disruption is not None and d>min_disruption:
                return
            if min_disruption is None or d<min_disruption:
                min_disruption=d
                frontier=[]
        item=([dict(x) for x in sorted(selections,key=lambda x:(x["id"],x["start"]))],result)
        minimum=Fraction(*result["minimum"])
        quality=_quality(item)
        if any(Fraction(*other[1]["minimum"])>=minimum and _quality(other)<=quality for other in frontier):
            return
        frontier=[other for other in frontier if not (minimum>=Fraction(*other[1]["minimum"]) and quality<=_quality(other))]
        frontier.append(item)
    if baseline_result and baseline_result["feasible"]:
        record(baseline,baseline_result)
    def visit(index,selected,sources):
        nonlocal nodes,evaluated,truncated,evaluation_incomplete
        if nodes>=node_limit:
            truncated=True
            return
        nodes+=1
        if index==len(s["activities"]):
            evaluated+=1
            result=_evaluate(s,selected)
            if result["feasible"]:
                record(selected,result)
            else:
                rejected.update(result["reasons"])
                if result["unknown"]:
                    unknown_reasons.update(result["reasons"])
                if any("RESOURCE_SEARCH_LIMIT" in reason for reason in result["reasons"]):
                    evaluation_incomplete=True
            return
        a=s["activities"][index]
        if not a["required"]:
            visit(index+1,selected,sources)
        if a["source_key"] in sources:
            return
        for start in a["starts"]:
            if truncated:
                return
            # An overlap between two selected events cannot be repaired by adding
            # another event. Route feasibility is intentionally not used here:
            # an intervening connecting stop may make a route possible.
            end=start+a["duration"]
            overlap=False
            for prev in selected:
                other=s["_amap"][prev["id"]]
                if set(a["attendees"]) & set(other["attendees"]):
                    if max(start,prev["start"]) < min(end,prev["start"]+other["duration"]):
                        overlap=True
                        break
            if overlap:
                continue
            selected.append({"id":a["id"],"start":start})
            visit(index+1,selected,sources|{a["source_key"]})
            selected.pop()
    visit(0,[],set())
    complete=not truncated and not evaluation_incomplete
    search={"complete":complete,"nodes":nodes,"evaluated":evaluated,
            "node_limit":node_limit,"scope":"finite_verified_model",
            "best_minimum":None,"fairness_upper_bound":[1,1]}
    if not frontier:
        if not complete:
            status="UNKNOWN"
        elif unknown_reasons:
            status="NEEDS_INFORMATION"
        else:
            status="INFEASIBLE"
        return {**base_output,"status":status,"selections":[],"search":search,
                "reasons":sorted(rejected),"conditional_options":sorted(unknown_reasons)}
    best_min=max(Fraction(*item[1]["minimum"]) for item in frontier)
    search["best_minimum"]=_pair(best_min)
    if complete:
        search["fairness_upper_bound"]=_pair(best_min)
    floor=best_min-s["policy"]["epsilon"]
    selected,result=min((item for item in frontier if Fraction(*item[1]["minimum"])>=floor),key=_quality)
    plan_digest=fingerprint({"version":VERSION,"input_digest":digest,"selections":selected})
    return {**base_output,**{k:v for k,v in result.items() if k not in ("valid","feasible","unknown")},
            "status":"OPTIMAL" if complete else "FEASIBLE","selections":selected,
            "search":search,"conditional_options":sorted(unknown_reasons),
            "plan_digest":plan_digest,
            "retained_baseline":baseline is not None and _selection_key(selected)==_selection_key(baseline)}


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario",type=Path)
    parser.add_argument("--node-limit",type=int,default=200000)
    args=parser.parse_args()
    print(json.dumps(solve(json.loads(args.scenario.read_text()),args.node_limit),indent=2,sort_keys=True))
