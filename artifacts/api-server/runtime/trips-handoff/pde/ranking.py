"""Versioned, bounded recommendation policy. Catalog/context are trusted fixtures.

No inference, network I/O, booking, admission, money mutation or private calendar
write occurs here. A slate is a menu of individually checked alternatives.
"""
from collections import Counter
from itertools import combinations
import hashlib
import re

from .common import PDEError, canonical, digest, identifier, integer

POLICY_VERSION = "rumazi-pde/1.0.0"
TAXONOMY = frozenset(("food", "culture", "nature", "adventure", "relaxation", "shopping", "nightlife", "art", "history", "family", "wellness", "architecture"))
FEATURES = ("relevance", "fit", "quality", "freshness", "interest", "novelty", "trend")
WEIGHTS = {
    "discovery": (35, 20, 15, 10, 10, 10, 0),
    "trip_planning": (30, 35, 15, 5, 10, 5, 0),
    "pulse": (25, 15, 15, 20, 10, 5, 10),
    "trail": (30, 15, 20, 10, 10, 15, 0),
    "trending": (15, 10, 15, 15, 10, 5, 30),
}
CONTEXT_FIELDS = frozenset("viewer_id request_id session_id now_s surface city_id origin_id window_start_s window_end_s budget_minor currency party_size k session_interests history_interests personalization_consent seen_ids hidden_ids blocked_creators requirements routes trail_id".split())
CANDIDATE_FIELDS = frozenset("candidate_id kind creator_id place_id trail_id city_id categories cost_minor currency duration_s available_from_s available_until_s capacity availability safety visibility allowed_viewers verified_requirements quality_bp source evidence".split())
ROUTE_FIELDS = frozenset("origin_id out_s return_s cost_minor observed_s valid_until_s".split())
SOURCE_FIELDS = frozenset("revision observed_s valid_until_s".split())
EVIDENCE_FIELDS = frozenset("exposures successes trend_bp".split())


def fields(value, expected, label):
    if type(value) is not dict or set(value) != expected:
        raise PDEError("INVALID_SCHEMA", label)


def identifiers(values, label, maximum=2048, allowed=None):
    if type(values) is not list or len(values)>maximum:
        raise PDEError("INVALID_LIST", label)
    for value in values:
        identifier(value, label)
        if allowed is not None and value not in allowed:
            raise PDEError("INVALID_ENUM", label)
    if len(set(values)) != len(values):
        raise PDEError("DUPLICATE_VALUE", label)


def currency(value):
    if type(value) is not str or re.fullmatch(r"[A-Z]{3}", value) is None:
        raise PDEError("INVALID_CURRENCY")


def optional_id(value, label):
    if value is not None:
        identifier(value, label)


def interest_map(value, label):
    if type(value) is not dict or len(value)>len(TAXONOMY):
        raise PDEError("INVALID_INTERESTS", label)
    for category, weight in value.items():
        if category not in TAXONOMY:
            raise PDEError("INVALID_INTERESTS", label)
        integer(weight, label, 0, 10000)


def interval(observed, valid, label):
    integer(observed, label)
    integer(valid, label)
    if valid <= observed:
        raise PDEError("INVALID_INTERVAL", label)


def validate_context(ctx):
    fields(ctx, CONTEXT_FIELDS, "context")
    for key in ("viewer_id", "request_id", "session_id", "city_id", "origin_id"):
        identifier(ctx[key], key)
    if type(ctx["surface"]) is not str or ctx["surface"] not in WEIGHTS:
        raise PDEError("INVALID_SURFACE")
    for key in ("now_s", "window_start_s", "window_end_s", "budget_minor"):
        integer(ctx[key], key)
    if ctx["window_start_s"] < ctx["now_s"] or ctx["window_end_s"] <= ctx["window_start_s"]:
        raise PDEError("INVALID_INTERVAL", "window")
    currency(ctx["currency"])
    integer(ctx["party_size"], "party_size", 1, 32)
    integer(ctx["k"], "k", 1, 8)
    if type(ctx["personalization_consent"]) is not bool:
        raise PDEError("INVALID_BOOLEAN", "personalization_consent")
    interest_map(ctx["session_interests"], "session_interests")
    interest_map(ctx["history_interests"], "history_interests")
    for key in ("seen_ids", "hidden_ids", "blocked_creators", "requirements"):
        identifiers(ctx[key], key)
    optional_id(ctx["trail_id"], "trail_id")
    if ctx["trail_id"] is not None and ctx["surface"] != "trail":
        raise PDEError("INVALID_TRAIL_CONTEXT")
    if type(ctx["routes"]) is not dict or len(ctx["routes"])>256:
        raise PDEError("INVALID_ROUTES")
    for place, route in ctx["routes"].items():
        identifier(place, "route_place")
        fields(route, ROUTE_FIELDS, "route")
        identifier(route["origin_id"], "route_origin")
        for key in ("out_s", "return_s", "cost_minor"):
            integer(route[key], key)
        interval(route["observed_s"], route["valid_until_s"], "route_source")


def validate_candidate(item):
    fields(item, CANDIDATE_FIELDS, "candidate")
    for key in ("candidate_id", "place_id", "city_id"):
        identifier(item[key], key)
    optional_id(item["creator_id"], "creator_id")
    optional_id(item["trail_id"], "trail_id")
    if item["kind"] not in ("place", "outing", "trail"):
        raise PDEError("INVALID_KIND")
    identifiers(item["categories"], "categories", 6, TAXONOMY)
    if not item["categories"]:
        raise PDEError("INVALID_CATEGORIES")
    integer(item["cost_minor"], "cost_minor")
    currency(item["currency"])
    integer(item["duration_s"], "duration_s", 1)
    interval(item["available_from_s"], item["available_until_s"], "availability")
    if item["capacity"] is not None:
        integer(item["capacity"], "capacity")
    for key in ("availability", "safety"):
        if item[key] not in ("PASS", "FAIL", "UNKNOWN"):
            raise PDEError("INVALID_TRUTH", key)
    if item["visibility"] not in ("public", "restricted"):
        raise PDEError("INVALID_VISIBILITY")
    identifiers(item["allowed_viewers"], "allowed_viewers")
    identifiers(item["verified_requirements"], "verified_requirements")
    integer(item["quality_bp"], "quality_bp", 0, 10000)
    fields(item["source"], SOURCE_FIELDS, "source")
    integer(item["source"]["revision"], "revision", 1)
    interval(item["source"]["observed_s"], item["source"]["valid_until_s"], "source")
    fields(item["evidence"], EVIDENCE_FIELDS, "evidence")
    integer(item["evidence"]["exposures"], "exposures")
    integer(item["evidence"]["successes"], "successes", 0, item["evidence"]["exposures"])
    integer(item["evidence"]["trend_bp"], "trend_bp", 0, 10000)


def affinity(interests, categories):
    denominator = sum(interests.values())
    return 5000 if not denominator else 10000*sum(interests.get(c, 0) for c in categories)//denominator


def tie_key(candidate_id, context):
    value = [POLICY_VERSION, context["viewer_id"], context["now_s"]//86400, candidate_id]
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def eligibility(item, ctx):
    """Internal reason categories; never returns hidden IDs/private commitments."""
    now = ctx["now_s"]
    source = item["source"]
    if not source["observed_s"] <= now < source["valid_until_s"]:  # MUTATION: source_expiry
        return "SOURCE_NOT_CURRENT", None
    if item["visibility"] == "restricted" and ctx["viewer_id"] not in item["allowed_viewers"]:  # MUTATION: acl
        return "NOT_VISIBLE", None
    if item["candidate_id"] in ctx["hidden_ids"] or item["creator_id"] in ctx["blocked_creators"]:
        return "PERSONAL_EXCLUSION", None
    if item["city_id"] != ctx["city_id"]:
        return "CITY_MISMATCH", None
    if ctx["trail_id"] is not None and item["trail_id"] != ctx["trail_id"]:
        return "TRAIL_MISMATCH", None
    if item["availability"] != "PASS" or item["safety"] != "PASS":
        return "REQUIRED_FACT_NOT_PASS", None
    if item["capacity"] is None or item["capacity"] < ctx["party_size"]:
        return "CAPACITY_UNAVAILABLE", None
    if item["currency"] != ctx["currency"]:
        return "CURRENCY_MISMATCH", None
    if not set(ctx["requirements"]) <= set(item["verified_requirements"]):
        return "REQUIREMENT_UNVERIFIED", None
    route = ctx["routes"].get(item["place_id"])
    if route is None or route["origin_id"] != ctx["origin_id"]:
        return "ROUTE_UNKNOWN", None
    if not route["observed_s"] <= now < route["valid_until_s"]:
        return "ROUTE_NOT_CURRENT", None
    total = integer(item["cost_minor"] + route["cost_minor"], "total_cost")
    if total > ctx["budget_minor"]:
        return "BUDGET_EXCEEDED", None
    arrival = integer(ctx["window_start_s"] + route["out_s"], "arrival")
    start = max(arrival, item["available_from_s"])
    end = integer(start + item["duration_s"], "end")
    returned = integer(end + route["return_s"], "return")
    if end > item["available_until_s"] or returned > ctx["window_end_s"]:
        return "TIME_INFEASIBLE", None
    return None, {"start_s": start, "end_s": end, "return_s": returned, "total_cost_minor": total}


def feature_vector(item, ctx, timing):
    session = affinity(ctx["session_interests"], item["categories"])
    history = affinity(ctx["history_interests"], item["categories"])
    relevance = (7*session+3*history)//10 if ctx["personalization_consent"] and ctx["history_interests"] else session  # MUTATION: consent
    budget = ctx["budget_minor"]
    money = 10000 if budget == 0 else 10000*(budget-timing["total_cost_minor"])//budget
    time = 10000*(ctx["window_end_s"]-timing["return_s"])//(ctx["window_end_s"]-ctx["window_start_s"])
    source = item["source"]
    evidence = item["evidence"]
    return {
        "relevance": relevance,
        "fit": (money+time)//2,
        "quality": item["quality_bp"],
        "freshness": 10000*(source["valid_until_s"]-ctx["now_s"])//(source["valid_until_s"]-source["observed_s"]),
        "interest": 10000*(evidence["successes"]+4)//(evidence["exposures"]+8),
        "novelty": 0 if item["candidate_id"] in ctx["seen_ids"] else 10000,
        "trend": evidence["trend_bp"],
    }


def score_candidates(candidates, context):
    validate_context(context)
    if type(candidates) is not list or len(candidates)>256:
        raise PDEError("CATALOG_LIMIT")
    ids = set()
    for candidate in candidates:
        validate_candidate(candidate)
        if candidate["candidate_id"] in ids:
            raise PDEError("DUPLICATE_CANDIDATE")
        ids.add(candidate["candidate_id"])
    scored = []
    rejections = Counter()
    for item in candidates:
        reason, timing = eligibility(item, context)
        if reason:
            rejections[reason] += 1
            continue
        features = feature_vector(item, context, timing)
        utility = sum(w*features[name] for name, w in zip(FEATURES, WEIGHTS[context["surface"]]))//100
        scored.append({"item": item, "timing": timing, "features": features, "utility_bp": utility,
                       "tie": tie_key(item["candidate_id"], context)})
    scored.sort(key=lambda x: (-x["utility_bp"], x["tie"], x["item"]["candidate_id"]))
    best = max((x["utility_bp"] for x in scored), default=0)
    for value in scored:
        value["exploration"] = value["item"]["evidence"]["exposures"] < 20 and value["utility_bp"] >= 5000 and value["utility_bp"] >= best-1000
    return scored, dict(rejections)


def permitted(slate):
    creators = Counter()
    places = set()
    for value in slate:
        item = value["item"]
        if item["place_id"] in places:  # MUTATION: place_cap
            return False
        places.add(item["place_id"])
        creator = item["creator_id"]
        if creator is not None:
            creators[creator] += 1
            if creators[creator] > 2:  # MUTATION: creator_cap
                return False
    return True


def objective(slate, context):
    desired = {k for k, v in context["session_interests"].items() if v>0}
    covered = set().union(*(set(x["item"]["categories"]) & desired for x in slate)) if slate else set()
    return (len(slate), int(any(x["exploration"] for x in slate)),
            sum(x["utility_bp"] for x in slate)+300*min(5, len(covered)))


def slate_tie(slate):
    return tuple(sorted((x["tie"], x["item"]["candidate_id"]) for x in slate))


def select_exact(scored, context):
    for count in range(min(context["k"], len(scored)), -1, -1):
        best = None
        best_objective = None
        for slate in combinations(scored, count):
            if not permitted(slate):
                continue
            obj = objective(slate, context)
            if best is None or obj > best_objective or (obj == best_objective and slate_tie(slate) < slate_tie(best)):
                best, best_objective = slate, obj
        if best is not None:
            return list(best)
    return []


def select_beam(scored, context):
    states = [()]
    # Reserve room for unfinished slates so later candidates can still enter.
    # Across all sizes the retained-state count never exceeds 128.
    per_size_width = max(1, 128//(context["k"]+1))
    for index, value in enumerate(scored):
        expanded = list(states)
        for state in states:
            if len(state)<context["k"]:
                slate = [scored[i] for i in state]+[value]
                if permitted(slate):
                    expanded.append(state+(index,))
        def order(state):
            slate = [scored[i] for i in state]
            obj = objective(slate, context)
            return (-obj[0], -obj[1], -obj[2], slate_tie(slate))
        buckets = {}
        for state in set(expanded):
            buckets.setdefault(len(state), []).append(state)
        states = [state for size in sorted(buckets)
                  for state in sorted(buckets[size], key=order)[:per_size_width]]
        states.sort(key=order)
    return [scored[i] for i in states[0]]


def rank(candidates, context):
    scored, _ = score_candidates(candidates, context)
    exact = len(scored)<=18
    selected = select_exact(scored, context) if exact else select_beam(scored, context)
    selected.sort(key=lambda x: (-x["utility_bp"], x["tie"], x["item"]["candidate_id"]))
    items = []
    for value in selected:
        item = value["item"]
        features = value["features"]
        reasons = ["current_source", "fits_available_window", "within_budget"]
        if affinity(context["session_interests"], item["categories"])>5000:
            reasons.append("matches_stated_interests")
        elif features["relevance"]>5000 and context["personalization_consent"]:
            reasons.append("matches_consented_preferences")
        if value["exploration"]:
            reasons.append("low_exposure_discovery")
        if context["surface"] == "trending" and features["trend"]>0:
            reasons.append("qualified_recent_activity")
        items.append({"candidate_id": item["candidate_id"], "kind": item["kind"], "place_id": item["place_id"],
                      "creator_id": item["creator_id"], "utility_bp": value["utility_bp"], "features": features,
                      "reason_codes": reasons, "source_revision": item["source"]["revision"],
                      "proposed_start_s": value["timing"]["start_s"], "proposed_end_s": value["timing"]["end_s"]})
    semantic_context = dict(context)
    if not context["personalization_consent"]:
        semantic_context["history_interests"] = {}
    obj = objective(selected, context)
    return {"policy_version": POLICY_VERSION, "context_digest": digest(semantic_context),
            "status": "ok" if items else "no_recommendations", "items": items,
            "solver": "exact" if exact else "beam", "optimal": exact,
            "eligible_count": len(scored), "exploration_selected": bool(obj[1]),
            "objective": {"cardinality": obj[0], "exploration": obj[1], "utility_and_coverage_bp": obj[2]}}
