"""Read-only comparison of independently reviewed visits alongside a fixed Trail."""
from copy import deepcopy
from pde.common import PDEError, canonical, identifier, integer
from pde.handoff import trips_module
from whole_trail import ambiguous_overlap, build_scenario, evaluate_selection, one_obligation, vehicle_window_conflict


def require(condition):
    if not condition:
        raise PDEError('FRESH_OPTION_EVIDENCE_REQUIRED')


def reviewed_credits(job, now, snapshot, scenario):
    scope = {key: job[key] for key in ('trip', 'version', 'generation', 'request', 'quote')}
    scope['surface'] = job['binding']['surface']
    require(snapshot['complete'] is True and canonical(scope) == canonical(snapshot['scope']))
    require(integer(snapshot['observed']) <= now < integer(snapshot['until']))
    require(now < job['binding']['until'] and all(now < leg['until'] for leg in job['legs']))
    exposure = snapshot['exposure']
    limits = {p['id']: p['budget'] for p in scenario['participants']}
    require(set(exposure) == set(limits))
    for person, limits_by_unit in limits.items():
        require(set(exposure[person]) == set(limits_by_unit))
        for amount in exposure[person].values():
            integer(amount)

    visits = snapshot['visits']
    require(type(visits) is list and 0 < len(visits) <= 8)
    bindings = {}
    for stop, activity in zip(job['binding']['stops'], scenario['activities']):
        bindings[activity['id']] = (activity['source_key'], stop['source_revision'],
                                    stop['source_receipt'], job['quote'], stop['start'])
    for visit in visits:
        aid = identifier(visit['id'])
        require(aid not in bindings and visit.get('required', False) is False)
        require(len(visit['starts']) == 1 and type(visit['starts']) is list)
        require(visit['open_windows'] and visit.get('capacity') is not None)
        require(now < integer(visit['valid_until']))
        bindings[aid] = (identifier(visit['source_key']), integer(visit['source_revision'], minimum=1),
                         identifier(visit['source_receipt']), identifier(visit['quote']), integer(visit['starts'][0]))
        scenario['activities'].append(dict(visit, required=False, capacity_required=True))

    activities = {a['id']: a for a in scenario['activities']}
    for activity in activities.values():
        require(now < integer(activity['valid_until']))
        for payer, costs in activity['costs'].items():
            require(all(unit in limits[payer] for unit, value in costs.items() if integer(value)))

    # One attested receipt line per allocation. Ambiguous or partially credited
    # allocations need finer owner evidence before this comparison can run.
    available = deepcopy(exposure)
    credits = {}
    seen = set()
    for line in snapshot['credits']:
        aid, payer, unit = line['id'], line['payer'], line['currency']
        receipt = (payer, identifier(line['receipt']), integer(line['line']))
        binding = (line['source_key'], line['source_revision'], line['source_receipt'], line['quote'], line['start'])
        require(aid in bindings and canonical(bindings[aid]) == canonical(binding))
        amount = integer(line['amount'], minimum=1)
        key = (aid, payer, unit)
        require(receipt not in seen and key not in credits)
        require(activities[aid]['costs'][payer][unit] == amount and available[payer][unit] >= amount)
        available[payer][unit] -= amount
        seen.add(receipt)
        credits[key] = amount
    return credits


def account(scenario, exposure, credits, selection=None):
    """Compile selection-dependent credit into cost, then verify at gross price."""
    model = deepcopy(scenario)
    people = {p['id']: p for p in model['participants']}
    activities = {a['id']: a for a in model['activities']}
    for payer, person in people.items():
        for unit, amount in exposure[payer].items():
            person['budget'][unit] -= amount
    for (aid, payer, unit), amount in credits.items():
        if selection is None:
            # C - selected_credit + reserve <= limit - exposure. Fixed starts
            # and unique lines make this exact for every subset in one solve.
            activities[aid]['costs'][payer][unit] -= amount
            activities[aid]['price'][unit] -= amount
        elif aid in selection:
            people[payer]['budget'][unit] += amount
    for person in people.values():
        for unit, balance in person['budget'].items():
            if balance < 0:
                person['budget'][unit] = 0
                person['reserve'][unit] = person['reserve'].get(unit, 0) - balance
    return model


def compare_options(job, now, snapshot, node_limit):
    scenario, original = build_scenario(job, now)
    scenario['baseline'] = original
    credits = reviewed_credits(job, now, snapshot, scenario)
    exposure = snapshot['exposure']
    solver = trips_module()
    model = account(scenario, exposure, credits)
    result = solver.solve(model, node_limit=integer(node_limit, minimum=1, maximum=512))
    search = result.get('search', {})
    status = result['status']
    chosen = []
    complete = search.get('complete', False)
    # Every optional selection retains the same named vehicles and fixed
    # visits. Removing every optional visit still cannot repair this conflict.
    ambiguous = ambiguous_overlap(scenario, original)
    if status in ('NEEDS_INFORMATION', 'OPTIMAL', 'FEASIBLE') or (status == 'INFEASIBLE' and ambiguous):
        # A possible copy can only weaken a proof. Never use the relaxed
        # calendar to validate a selection, transfer credit or grant a seat.
        fixed = one_obligation(scenario, original) if ambiguous else scenario
        if vehicle_window_conflict(job, fixed):
            status, complete = 'INFEASIBLE', False
        elif ambiguous:
            status, complete = 'NEEDS_INFORMATION', False
    if status in ('OPTIMAL', 'FEASIBLE'):
        selected = {row['id'] for row in result['selections']}
        gross = account(scenario, exposure, credits, selected)
        exact, boarded = evaluate_selection(job, now, gross, result['selections'])
        if exact['status'] != 'FEASIBLE':
            status, complete = 'NEEDS_INFORMATION', False
        else:
            chosen = sorted(v['id'] for v in snapshot['visits'] if v['id'] in selected)
            if boarded or result.get('conditional_options'):
                status, complete = 'FEASIBLE', False
    return dict(status=status, complete=complete, nodes=search.get('nodes', 0),
                optional=chosen, certificate=None)
