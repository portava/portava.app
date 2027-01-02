"""Read-only, source-bound PDE proposal into the retained Trips evaluator.

All context, catalog and full-group scenario reads are trusted offline fixtures.
This adapter creates no booking, admission, payment, vote or calendar update.
"""
from copy import deepcopy
import hashlib
import importlib.util
from pathlib import Path
import re

from .common import PDEError, digest, identifier, integer
from .ranking import POLICY_VERSION, score_candidates
from .service import intent_fingerprint


TRIPS_FILE = Path(__file__).resolve().parents[1]/'vendor/trips_v1_0_3/planner.py'
TRIPS_SHA256 = '27c3ed8988d0c1fec8aadf42259eef8a10f78bd7bf1e812ebec50724e281609f'
_TRIPS = None
PROPOSAL_FIELDS = frozenset(('schema_version', 'policy_version', 'candidate_id',
    'viewer_id', 'session_id', 'request_id', 'intent_digest', 'source_digest',
    'route_digest', 'material_digest', 'source_revision', 'proposed_start_s',
    'proposed_end_s', 'issued_s', 'expires_s', 'proposal_only'))


def trips_module():
    """Load a pinned file under a private name, avoiding the global planner name."""
    global _TRIPS
    if hashlib.sha256(TRIPS_FILE.read_bytes()).hexdigest() != TRIPS_SHA256:
        raise PDEError('TRIPS_DEPENDENCY_CHANGED')
    if _TRIPS is None:
        spec = importlib.util.spec_from_file_location('rumazi_pde_retained_trips_1_0_3', TRIPS_FILE)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _TRIPS = module
    return _TRIPS


def _current(candidate_id, candidates, context):
    identifier(candidate_id, 'candidate_id')
    scored, _ = score_candidates(candidates, context)
    for value in scored:
        if value['item']['candidate_id'] == candidate_id:
            return value
    raise PDEError('CANDIDATE_NOT_ELIGIBLE')


def _bindings(value, context):
    # Interest counters can change without changing an offered service. All
    # actual source terms, ACL and source timestamps remain bound here.
    candidate = {k: deepcopy(v) for k, v in value['item'].items() if k != 'evidence'}
    for key in ('categories', 'allowed_viewers', 'verified_requirements'):
        candidate[key] = sorted(candidate[key])
    route = deepcopy(context['routes'][candidate['place_id']])
    source_digest = digest(candidate)
    route_digest = digest(route)
    material = {'candidate_id': candidate['candidate_id'], 'source_digest': source_digest,
                'route_digest': route_digest, 'viewer_id': context['viewer_id'],
                'party_size': context['party_size'], 'currency': context['currency'],
                'proposed_start_s': value['timing']['start_s'],
                'proposed_end_s': value['timing']['end_s']}
    return source_digest, route_digest, digest(material)


def make_proposal(result, candidate_id, candidates, context):
    """Make fresh review material from a current ranking; it grants no action."""
    value = _current(candidate_id, candidates, context)
    semantic = deepcopy(context)
    if not semantic['personalization_consent']:
        semantic['history_interests'] = {}
    if type(result) is not dict or result.get('policy_version') != POLICY_VERSION or result.get('context_digest') != digest(semantic):
        raise PDEError('RANKING_CONTEXT_MISMATCH')
    if type(result.get('items')) is not list:
        raise PDEError('INVALID_RANKING_RESULT')
    matches = [item for item in result['items'] if type(item) is dict and item.get('candidate_id') == candidate_id]
    if len(matches) != 1:
        raise PDEError('CANDIDATE_NOT_SELECTED')
    selected = matches[0]
    fresh = value['item']
    expected = {'kind': fresh['kind'], 'place_id': fresh['place_id'], 'creator_id': fresh['creator_id'],
                'source_revision': fresh['source']['revision'],
                'proposed_start_s': value['timing']['start_s'], 'proposed_end_s': value['timing']['end_s'],
                'utility_bp': value['utility_bp'], 'features': value['features']}
    if any(selected.get(k) != v for k, v in expected.items()):
        raise PDEError('RANKING_SOURCE_MISMATCH')
    sd, rd, md = _bindings(value, context)
    expires = min(integer(context['now_s']+300, 'proposal_expiry'), fresh['source']['valid_until_s'],
                  context['routes'][fresh['place_id']]['valid_until_s'])
    return {'schema_version': 1, 'policy_version': POLICY_VERSION, 'candidate_id': candidate_id,
            'viewer_id': context['viewer_id'], 'session_id': context['session_id'],
            'request_id': context['request_id'], 'intent_digest': intent_fingerprint(context),
            'source_digest': sd, 'route_digest': rd, 'material_digest': md,
            'source_revision': fresh['source']['revision'],
            'proposed_start_s': value['timing']['start_s'], 'proposed_end_s': value['timing']['end_s'],
            'issued_s': context['now_s'], 'expires_s': expires, 'proposal_only': True}


def _validate_proposal(proposal):
    if type(proposal) is not dict or set(proposal) != PROPOSAL_FIELDS:
        raise PDEError('INVALID_PROPOSAL_SCHEMA')
    if type(proposal['schema_version']) is not int or proposal['schema_version'] != 1:
        raise PDEError('INVALID_PROPOSAL_VERSION')
    if proposal['policy_version'] != POLICY_VERSION or proposal['proposal_only'] is not True:
        raise PDEError('INVALID_PROPOSAL_AUTHORITY')
    for key in ('candidate_id', 'viewer_id', 'session_id', 'request_id'):
        identifier(proposal[key], key)
    for key in ('intent_digest', 'source_digest', 'route_digest', 'material_digest'):
        if type(proposal[key]) is not str or not re.fullmatch('[0-9a-f]{64}', proposal[key]):
            raise PDEError('INVALID_PROPOSAL_DIGEST')
    for key in ('source_revision', 'proposed_start_s', 'proposed_end_s', 'issued_s', 'expires_s'):
        integer(proposal[key], key)
    if (proposal['source_revision'] < 1 or proposal['proposed_start_s'] >= proposal['proposed_end_s']
            or proposal['issued_s'] >= proposal['expires_s'] or proposal['expires_s'] > proposal['issued_s']+300):
        raise PDEError('INVALID_PROPOSAL_INTERVAL')


def _money(mapping, currency, code):
    if type(mapping) is not dict or set(mapping)-{currency}:
        raise PDEError(code)
    return integer(mapping.get(currency, 0), code)


def _int_equal(value, expected, code):
    integer(value, code)
    if value != expected:
        raise PDEError(code)


def _require_scenario_binding(proposal, value, context, scenario):
    if type(scenario) is not dict or type(scenario.get('participants')) is not list or type(scenario.get('activities')) is not list or type(scenario.get('travel')) is not list:
        raise PDEError('INVALID_TRUSTED_SCENARIO')
    _int_equal(scenario.get('now'), context['now_s'], 'SCENARIO_CLOCK_MISMATCH')
    people = scenario['participants']
    if any(type(p) is not dict or type(p.get('id')) is not str for p in people):
        raise PDEError('INVALID_SCENARIO_PARTICIPANTS')
    for participant in people:
        # The retained planner defaults omitted recurrence coverage to True.
        # A production reader must attest coverage explicitly at this boundary.
        # Explicit False is preserved for Trips to report NEEDS_INFORMATION.
        if type(participant.get('recurrence_complete')) is not bool:
            raise PDEError('RECURRENCE_EVIDENCE_REQUIRED')
        if type(participant.get('calendar_complete')) is not bool:
            raise PDEError('CALENDAR_EVIDENCE_REQUIRED')
    pmap = {p['id']: p for p in people}
    if len(pmap) != len(people) or context['viewer_id'] not in pmap:
        raise PDEError('SCENARIO_VIEWER_MISMATCH')
    matching = [a for a in scenario['activities'] if type(a) is dict and a.get('id') == proposal['candidate_id']]
    if len(matching) != 1:
        raise PDEError('SCENARIO_ACTIVITY_MISMATCH')
    a = matching[0]
    c = value['item']
    currency = context['currency']
    if a.get('place') != c['place_id'] or a.get('end_place', a.get('place')) != c['place_id']:
        raise PDEError('SCENARIO_PLACE_MISMATCH')
    if a.get('source_key') != 'pde:'+c['candidate_id']:
        raise PDEError('SCENARIO_SOURCE_MISMATCH')
    starts = a.get('starts')
    if type(starts) is not list or len(starts) != 1:
        raise PDEError('SCENARIO_START_MISMATCH')
    _int_equal(starts[0], proposal['proposed_start_s'], 'SCENARIO_START_MISMATCH')
    _int_equal(a.get('duration'), c['duration_s'], 'SCENARIO_DURATION_MISMATCH')
    _int_equal(a.get('valid_until'), c['source']['valid_until_s'], 'SCENARIO_SOURCE_EXPIRY_MISMATCH')
    if a.get('open_windows') != [[c['available_from_s'], c['available_until_s']]]:
        raise PDEError('SCENARIO_OPEN_WINDOW_MISMATCH')
    if a.get('capacity_required') is not True:
        raise PDEError('SCENARIO_CAPACITY_MISMATCH')
    _int_equal(a.get('capacity'), c['capacity'], 'SCENARIO_CAPACITY_MISMATCH')
    if a.get('access') != {r: 'yes' for r in c['verified_requirements']}:
        raise PDEError('SCENARIO_ACCESS_SOURCE_MISMATCH')
    if a.get('transport_mode') is not None or a.get('travel_seconds', 0) != 0:
        raise PDEError('MOVING_ACTIVITY_ADAPTER_REQUIRED')
    if type(a.get('price')) is not dict or set(a['price']) != {currency} or _money(a['price'], currency, 'SCENARIO_PRICE_MISMATCH') != c['cost_minor']:
        raise PDEError('SCENARIO_PRICE_MISMATCH')
    attendees = a.get('attendees')
    if (type(attendees) is not list or any(type(x) is not str for x in attendees)
            or len(attendees) != len(set(attendees)) or len(attendees) != context['party_size']
            or context['viewer_id'] not in attendees or not set(attendees).issubset(pmap)):
        raise PDEError('SCENARIO_PARTY_MISMATCH')
    allocations = a.get('costs')
    if type(allocations) is not dict or not set(allocations).issubset(pmap):
        raise PDEError('SCENARIO_ALLOCATION_MISMATCH')
    allocated = sum(_money(money, currency, 'SCENARIO_ALLOCATION_MISMATCH') for money in allocations.values())
    if allocated != c['cost_minor']:
        raise PDEError('SCENARIO_ALLOCATION_MISMATCH')
    viewer = pmap[context['viewer_id']]
    origin, endpoint = viewer.get('origin'), viewer.get('endpoint')
    if type(origin) is not dict or type(endpoint) is not dict:
        raise PDEError('SCENARIO_VIEWER_WINDOW_MISMATCH')
    if origin.get('place') != context['origin_id'] or endpoint.get('place') != context['origin_id']:
        raise PDEError('SCENARIO_VIEWER_ORIGIN_MISMATCH')
    _int_equal(origin.get('ready_at'), context['window_start_s'], 'SCENARIO_VIEWER_WINDOW_MISMATCH')
    _int_equal(endpoint.get('deadline'), context['window_end_s'], 'SCENARIO_VIEWER_WINDOW_MISMATCH')
    budget = _money(viewer.get('budget'), currency, 'SCENARIO_VIEWER_BUDGET_MISMATCH')
    reserve = _money(viewer.get('reserve', {}), currency, 'SCENARIO_VIEWER_BUDGET_MISMATCH')
    if budget-reserve != context['budget_minor']:
        raise PDEError('SCENARIO_VIEWER_BUDGET_MISMATCH')
    requirements = viewer.get('requirements', [])
    if type(requirements) is not list or any(type(x) is not str for x in requirements) or len(set(requirements)) != len(requirements) or set(requirements) != set(context['requirements']):
        raise PDEError('SCENARIO_VIEWER_REQUIREMENTS_MISMATCH')
    route = context['routes'][c['place_id']]
    direct = [r for r in scenario['travel'] if type(r) is dict and r.get('person') == context['viewer_id']]
    if len(direct) != 2:
        raise PDEError('VIEWER_ROUTE_ADAPTER_REQUIRED')
    if context['origin_id'] == c['place_id']:
        if route['out_s'] or route['return_s'] or route['cost_minor']:
            raise PDEError('SAME_PLACE_ROUTE_MISMATCH')
        outward, backward = direct
        if any(r.get('from') != c['place_id'] or r.get('to') != c['place_id'] for r in direct):
            raise PDEError('SCENARIO_ROUTE_ENDPOINT_MISMATCH')
    else:
        outs = [r for r in direct if r.get('from') == context['origin_id'] and r.get('to') == c['place_id']]
        backs = [r for r in direct if r.get('from') == c['place_id'] and r.get('to') == context['origin_id']]
        if len(outs) != 1 or len(backs) != 1:
            raise PDEError('SCENARIO_ROUTE_ENDPOINT_MISMATCH')
        outward, backward = outs[0], backs[0]
    _int_equal(outward.get('duration'), route['out_s'], 'SCENARIO_ROUTE_DURATION_MISMATCH')
    _int_equal(backward.get('duration'), route['return_s'], 'SCENARIO_ROUTE_DURATION_MISMATCH')
    route_cost = _money(outward.get('costs', {}), currency, 'SCENARIO_ROUTE_COST_MISMATCH') + _money(backward.get('costs', {}), currency, 'SCENARIO_ROUTE_COST_MISMATCH')
    if route_cost != route['cost_minor']:
        raise PDEError('SCENARIO_ROUTE_COST_MISMATCH')
    for profile in direct:
        _int_equal(profile.get('valid_until'), route['valid_until_s'], 'SCENARIO_ROUTE_EXPIRY_MISMATCH')
    # Other people's routes and every calendar/goal/coverage/access fact remain
    # exactly as supplied by the trusted full-group reader. Trips checks them.


def evaluate_proposal(proposal, candidates, context, scenario):
    """Validate current bindings and call unchanged Trips.evaluate once."""
    _validate_proposal(proposal)
    value = _current(proposal['candidate_id'], candidates, context)
    if any(proposal[key] != context[key] for key in ('viewer_id', 'session_id', 'request_id')):
        raise PDEError('PROPOSAL_SCOPE_MISMATCH')
    if not proposal['issued_s'] <= context['now_s'] < proposal['expires_s']:
        raise PDEError('PROPOSAL_EXPIRED')
    expected_expiry = min(proposal['issued_s']+300, value['item']['source']['valid_until_s'],
                          context['routes'][value['item']['place_id']]['valid_until_s'])
    if proposal['expires_s'] != expected_expiry:
        raise PDEError('PROPOSAL_EXPIRY_CHANGED')
    if proposal['intent_digest'] != intent_fingerprint(context):
        raise PDEError('PROPOSAL_INTENT_CHANGED')
    sd, rd, md = _bindings(value, context)
    if (proposal['source_digest'], proposal['route_digest'], proposal['material_digest']) != (sd, rd, md):
        raise PDEError('PROPOSAL_MATERIAL_CHANGED')
    if proposal['source_revision'] != value['item']['source']['revision'] or proposal['proposed_start_s'] != value['timing']['start_s'] or proposal['proposed_end_s'] != value['timing']['end_s']:
        raise PDEError('PROPOSAL_SOURCE_CHANGED')
    _require_scenario_binding(proposal, value, context, scenario)
    supplied = deepcopy(scenario)
    trips = trips_module()
    result = trips.evaluate(supplied, [{'id': proposal['candidate_id'], 'start': proposal['proposed_start_s']}])
    allowed = ('valid', 'feasible', 'unknown', 'minimum', 'mean', 'disruption')
    public = {k: deepcopy(result[k]) for k in allowed if k in result}
    reasons = set()
    for reason in result.get('reasons', []):
        prefix = str(reason).split(':', 1)[0]
        reasons.add(prefix if re.fullmatch('[A-Z_]+', prefix) else 'INVALID_SCENARIO')
    public['reasons'] = sorted(reasons)
    status = 'FEASIBLE' if result.get('feasible') else ('INVALID' if not result.get('valid') else ('NEEDS_INFORMATION' if result.get('unknown') else 'INFEASIBLE'))
    return {'proposal_only': True, 'selection_authority': 'proposal_only',
            'candidate_id': proposal['candidate_id'], 'proposal_digest': digest(proposal),
            'trips_version': trips.VERSION, 'trips_source_sha256': TRIPS_SHA256,
            'actual_trips_called': True, 'status': status, 'result': public}
