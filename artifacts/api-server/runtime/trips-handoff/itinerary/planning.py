"""Certified baseline reuse and conservative whole-trip replanning.

This module proposes schedules. It does not grant booking, cancellation,
participant, provider, or payment authority. All ordinary search and every
baseline feasibility check call the pinned, retained Trips implementation.
"""
from __future__ import annotations

from collections import defaultdict, deque
from copy import deepcopy
from fractions import Fraction
import json

from itinerary.bootstrap import trips_planner


VERSION = "itinerary-planning-1.0"
_TOP_METADATA = frozenset({"id", "title", "description", "notes", "metadata"})


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False)


def _entity_map(scenario, field):
    records = scenario.get(field, [])
    if not isinstance(records, list):
        raise ValueError("INVALID_ENTITY_LIST")
    result = {}
    for record in records:
        if not isinstance(record, dict) or not isinstance(record.get("id"), str):
            raise ValueError("INVALID_ENTITY_ID")
        if record["id"] in result:
            raise ValueError("DUPLICATE_ENTITY_ID")
        result[record["id"]] = record
    return result


def dependency_impact(previous_scenario, current_scenario):
    """Describe constraint dependencies, never a license to narrow search.

    Undirected closure covers attendees, explicit payers, prerequisites,
    alternative source identities, and each changed route's traveler. Changes
    in shared resources can propagate through those people to other stops.
    The group objective can couple otherwise disconnected components, so the
    optimizer still examines the full current finite model unless a complete
    baseline certificate proves the answer without search.
    """
    common = {"optimization_scope": "FULL_CURRENT_SCENARIO",
              "objective_scope": "WHOLE_GROUP", "safe_to_prune": False}
    if not isinstance(current_scenario, dict):
        return {**common, "valid_shape": False, "reasons": ["INVALID_CURRENT_SHAPE"],
                "changed_activities": [], "changed_participants": [],
                "changed_routes": [], "affected_activities": [],
                "affected_participants": [], "global_changes": [],
                "metadata_only": False}
    first = previous_scenario is None
    previous = {} if first else previous_scenario
    if not isinstance(previous, dict):
        return {**common, "valid_shape": False, "reasons": ["INVALID_PREVIOUS_SHAPE"],
                "changed_activities": [], "changed_participants": [],
                "changed_routes": [], "affected_activities": [],
                "affected_participants": [], "global_changes": [],
                "metadata_only": False}
    try:
        old = {field: _entity_map(previous, field)
               for field in ("activities", "participants", "travel")}
        new = {field: _entity_map(current_scenario, field)
               for field in ("activities", "participants", "travel")}
        changed = {field: {key for key in old[field].keys() | new[field].keys()
                           if _canonical(old[field].get(key)) != _canonical(new[field].get(key))}
                   for field in old}
        global_changes = sorted(key for key in previous.keys() | current_scenario.keys()
                                if key not in _TOP_METADATA | {"activities", "participants", "travel"}
                                and _canonical(previous.get(key)) != _canonical(current_scenario.get(key)))
        if set(old["participants"]) != set(new["participants"]):
            global_changes.append("participant_set")
        graph = defaultdict(set)

        def connect(left, right):
            graph[left].add(right)
            graph[right].add(left)

        for maps in (old, new):
            for aid, activity in maps["activities"].items():
                anode = ("activity", aid)
                graph[anode]
                people = set(activity.get("attendees", [])) | set(activity.get("costs", {}))
                for pid in people:
                    connect(anode, ("person", pid))
                for prerequisite in activity.get("requires", []):
                    connect(anode, ("activity", prerequisite))
                connect(anode, ("source", activity.get("source_key", aid)))
            for pid in maps["participants"]:
                graph[("person", pid)]
            for rid, route in maps["travel"].items():
                connect(("route", rid), ("person", route.get("person")))
        seeds = ({("activity", aid) for aid in changed["activities"]}
                 | {("person", pid) for pid in changed["participants"]}
                 | {("route", rid) for rid in changed["travel"]})
        if first or global_changes:
            seeds.update(graph)
        visited = set(seeds)
        queue = deque(seeds)
        while queue:
            for neighbor in graph[queue.popleft()]:
                if neighbor not in visited:
                    visited.add(neighbor)
                    queue.append(neighbor)
        return {**common, "valid_shape": True,
                "reasons": ["INITIAL_MODEL"] if first else [],
                "changed_activities": sorted(changed["activities"]),
                "changed_participants": sorted(changed["participants"]),
                "changed_routes": sorted(changed["travel"]),
                "affected_activities": sorted(value for kind, value in visited if kind == "activity"),
                "affected_participants": sorted(value for kind, value in visited if kind == "person"),
                "global_changes": sorted(set(global_changes)),
                "metadata_only": not first and not global_changes and not any(changed.values())}
    except (TypeError, ValueError, KeyError, OverflowError):
        # Diagnostics never turn an invalid shape into an optimistic local edit.
        return {**common, "valid_shape": False, "reasons": ["UNRESOLVED_DEPENDENCY_SHAPE"],
                "changed_activities": [], "changed_participants": [],
                "changed_routes": [], "affected_activities": [],
                "affected_participants": [], "global_changes": [],
                "metadata_only": False}


def _proof(scenario, evaluated):
    """Prove that the unique zero-disruption plan is globally preferred."""
    if not evaluated.get("valid") or not evaluated.get("feasible") or evaluated.get("unknown"):
        return None
    if evaluated["disruption"] != 0:
        return None
    policy = scenario.get("policy", {})
    mode = policy.get("mode", "maintain")
    mean = Fraction(*evaluated["mean"])
    material_gain = Fraction(policy.get("material_gain", "1/20"))
    change_penalty = Fraction(policy.get("change_penalty", "1/100"))
    headroom = Fraction(1) - mean
    minimum_change_threshold = material_gain + change_penalty
    evidence = {
        "baseline_currently_feasible": True,
        "baseline_disruption": 0,
        "distinct_plan_disruption_lower_bound": 1,
        "mean_utility_upper_bound": [1, 1],
        "baseline_mean": [mean.numerator, mean.denominator],
        "headroom": [headroom.numerator, headroom.denominator],
        "minimum_change_threshold": [minimum_change_threshold.numerator,
                                     minimum_change_threshold.denominator],
        "mode": mode,
    }
    if mode == "repair":
        return {**evidence, "kind": "ZERO_DISRUPTION_REPAIR"}
    if all(Fraction(*value) == 1 for value in evaluated["utilities"].values()):
        return {**evidence, "kind": "SATURATED_BASELINE"}
    if mode == "maintain" and headroom < minimum_change_threshold:
        return {**evidence, "kind": "MAINTAIN_GAIN_BOUND"}
    return None


def _certified_native_result(scenario, evaluated, proof, node_limit):
    selected = sorted(deepcopy(scenario["baseline"]), key=lambda x: (x["id"], x["start"]))
    digest = trips_planner.fingerprint(scenario)
    return {
        "version": trips_planner.VERSION,
        "policy_version": trips_planner.POLICY_VERSION,
        "input_digest": digest,
        "effective_mode": proof["mode"],
        **{key: deepcopy(value) for key, value in evaluated.items()
           if key not in ("valid", "feasible", "unknown")},
        "status": "OPTIMAL", "selections": selected,
        "search": {"complete": True, "nodes": 0, "evaluated": 0,
                   "node_limit": node_limit, "scope": "finite_verified_model",
                   "method": "algebraic_baseline_certificate",
                   "best_minimum": deepcopy(evaluated["minimum"]),
                   "fairness_upper_bound": deepcopy(evaluated["minimum"])},
        "conditional_options": [],
        "conditional_options_scope": "not_enumerated_certificate_dominates_alternatives",
        "plan_digest": trips_planner.fingerprint({"version": trips_planner.VERSION,
                                                   "input_digest": digest,
                                                   "selections": selected}),
        "retained_baseline": True,
    }


def _coverage_guard(scenario):
    """The new boundary never assumes recurrence coverage from omission."""
    if not isinstance(scenario, dict) or not isinstance(scenario.get("participants"), list):
        return None
    missing, wrong = [], []
    for participant in scenario["participants"]:
        if not isinstance(participant, dict) or not isinstance(participant.get("id"), str):
            return None  # Let the retained schema validator describe malformed entities.
        for field in ("calendar_complete", "recurrence_complete"):
            if field not in participant:
                missing.append(f"EXPLICIT_{field.upper()}_REQUIRED:{participant['id']}")
            elif type(participant[field]) is not bool:
                wrong.append(f"INVALID_BOOLEAN:{field}:{participant['id']}")
    if not missing and not wrong:
        return None
    try:
        digest = trips_planner.fingerprint(scenario)
    except (TypeError, ValueError, OverflowError):
        digest = None
        wrong.append("NON_JSON_OR_NONFINITE_INPUT")
    return {"version": trips_planner.VERSION, "policy_version": trips_planner.POLICY_VERSION,
            "producer": VERSION, "method": "explicit_calendar_coverage_guard",
            "input_digest": digest, "status": "INVALID" if wrong else "NEEDS_INFORMATION",
            "reasons": sorted(wrong or missing), "selections": []}


def replan(scenario, previous_scenario=None, node_limit=200000, allow_fast_path=True):
    """Return a full-domain retained Trips result or an algebraic certificate.

    ``previous_scenario`` is used only to explain dependency changes. It cannot
    supply approvals, commitments, cached feasibility, or an optimization result.
    Every fast path evaluates the *current* complete model, including routes,
    calendars, recurrence coverage, commitments, and every participant's budget.
    Set ``allow_fast_path=False`` for a native full-search comparison.
    """
    current = deepcopy(scenario)
    impact = dependency_impact(previous_scenario, current)
    work = {"native_called": False, "native_solve_calls": 0, "explicit_baseline_evaluations": 0,
            "native_reported_search_nodes": 0, "native_reported_search_evaluations": 0}
    certificate = None
    guard = _coverage_guard(current)
    options_valid = (type(node_limit) is int and 1 <= node_limit <= 10**15
                     and type(allow_fast_path) is bool)
    if not options_valid:
        native = {"version": trips_planner.VERSION,
                  "policy_version": trips_planner.POLICY_VERSION,
                  "status": "INVALID", "reasons": ["INVALID_REPLANNING_OPTIONS"],
                  "selections": []}
    elif guard is not None:
        native = guard
    else:
        baseline = current.get("baseline") if isinstance(current, dict) else None
        if allow_fast_path and baseline is not None:
            evaluated = trips_planner.evaluate(current, baseline)
            work["native_called"] = True
            work["explicit_baseline_evaluations"] = 1
            certificate = _proof(current, evaluated)
        if certificate is not None:
            native = _certified_native_result(current, evaluated, certificate, node_limit)
        else:
            native = trips_planner.solve(current, node_limit=node_limit)
            work["native_called"] = True
            work["native_solve_calls"] = 1
            search = native.get("search", {})
            work["native_reported_search_nodes"] = search.get("nodes", 0)
            work["native_reported_search_evaluations"] = search.get("evaluated", 0)
    return {"version": VERSION, "input_digest": native.get("input_digest"),
            "native_result": native, "impact": impact, "work": work,
            "certificate": certificate,
            "boundary_guard": "EXPLICIT_CALENDAR_COVERAGE" if options_valid and guard is not None else None,
            "authority": "SCHEDULE_PROPOSAL_ONLY"}
