"""Evaluate the selected ordered visit chain using only its reviewed materials."""
from pde.handoff import TRIPS_SHA256, trips_module


def personal_routes(job):
    binding, legs = job['binding'], job['legs']
    stops, crew = binding['stops'], job['attendees']
    visits = [binding['origin_stop'], *(s['stop'] for s in stops), binding['return_stop']]
    places = dict(zip(visits, [binding['origin'], *(s['place'] for s in stops), binding['origin']]))
    attendance = binding.get('stop_attendees', [crew] * len(stops))
    passengers = [leg.get('passengers', crew) for leg in legs]
    expected = {}
    for person in crew:
        sequence = [visits[0], *(s['stop'] for s, party in zip(stops, attendance) if person in party), visits[-1]]
        assigned = {(leg['from_stop'], leg['to_stop']): i for i, leg in enumerate(legs) if person in passengers[i]}
        pairs = list(zip(sequence, sequence[1:]))
        # Stop IDs distinguish separate visits to the same place and the origin from the return.
        # An intermediate ride that is absent from this timeline cannot establish a direct transfer.
        expected[person] = [assigned[pair] for pair in pairs] if set(pairs) == set(assigned) else None
    departures = dict(places)
    for stop in stops:
        movement = stop.get('booking_service', {}).get('movement')
        if movement:
            departures[stop['stop']] = movement['end_place']
    return places, departures, passengers, expected


def build_scenario(job, now):
    b = job['binding']
    stops, legs, shares = b['stops'], job['legs'], job['allocations']
    currency, crew, origin = b['currency'], job['attendees'], b['origin']
    attendance = b.get('stop_attendees', [crew for _ in stops])
    places, departures, passengers, expected = personal_routes(job)
    travel, people, activities = [], [], []
    coverage = {p['id']: p['facts']['stop_coverage'] for p in job['people']}
    complete = True
    for member in job['people']:
        person, f, native = member['id'], member['facts'], member['calendar']
        riding = any(person in party for party in passengers)
        commitments = native['commitments'] + f['commitments']
        # With no observations for a private detour its travel feasibility is unknown.
        walks = [walk for walk in native.get('private_walks', [])
                 if walk['key'] in f.get('private_walks', []) and walk['observed'] <= now < walk['until']]
        start_key = f.get('private_origin_walk')
        start = next((walk['from'] for walk in walks if walk['key'] == start_key), None)
        if start_key or commitments or (riding and not f['use_group_route']):
            complete = False
        # Trips charges a route to its rider. Non-riding sponsors reserve their
        # own explicitly approved fare once, separately from activity allocations.
        limits = f.get('currency_limits', {})
        budgets = {unit: limit['budget_minor'] for unit, limit in limits.items()}
        reserves = {unit: limit['reserve_minor'] for unit, limit in limits.items()}
        # The reviewed session owns the primary currency even on older jobs.
        budgets[currency] = f['budget_minor']
        reserves[currency] = f['reserve_minor']
        for i, leg in enumerate(legs):
            sponsorship = shares[len(stops)+i].get(person, 0)
            if sponsorship and person not in passengers[i]:
                unit = leg['currency']
                reserves[unit] = reserves.get(unit, 0) + sponsorship
        # Split/rejoin can require a direct leg from the member's preceding stop.
        # Only the exact published directed legs are evidence for that person.
        if person in crew and expected[person] is None:
            complete = False
        people.append(dict(id=person, calendar_complete=f['calendar_complete'] and native['complete']
                           and not native['unassigned_commitment'],
                           recurrence_complete=f['recurrence_complete'] and native['recurrence_complete'],
                           commitments=commitments, origin=dict(place=start or origin, ready_at=max(now,f['ready_at']),
                                       confirmed=f['origin_confirmed'] and (not start_key or start is not None)),
                           endpoint=dict(place=origin, deadline=min(f['deadline'], b['deadline']), prep=f['endpoint_prep'], access=f['endpoint_access']),
                           budget=budgets, reserve=reserves,
                           walk_limit=f['walk_limit'], modes=f['modes'], requirements=f['requirements'], goals=f['goals']))
        for walk in walks:
            travel.append(dict(id=f"{person}:walk:{walk['key']}", person=person,
                               **{'from':walk['from'], 'to':walk['to']}, mode=walk.get('mode','walk'), duration=walk['seconds'],
                               walking=walk['walking'], costs={walk.get('currency',currency):walk.get('fare',0)}, access=walk['access'], valid_until=walk['until'],
                               depart_from=walk['depart_from'], depart_until=walk['depart_until']))
        if not riding or not f['use_group_route']:
            continue
        for i, leg in enumerate(legs):
            if person not in passengers[i]:
                continue
            travel.append(dict(id=f"{person}:{i}", person=person, **{'from':departures[leg['from_stop']], 'to':places[leg['to_stop']]},
                               depart_from=leg['depart_from'], depart_until=leg['depart_until'], duration=leg['seconds'],
                               mode=leg['mode'], walking=leg['walking'], access=leg['access'],
                               costs={leg['currency']:shares[len(stops)+i].get(person,0)}, valid_until=leg['until']))
    for i, stop in enumerate(stops):
        unit = stop.get('currency', currency)
        activities.append(dict(id=stop['stop'], source_key='trail:'+job['version']+':'+stop['stop'],
                               place=stop['place'], starts=[stop['start']], duration=stop['duration'], attendees=attendance[i],
                               costs={payer:{unit:amount} for payer,amount in shares[i].items()},
                               price={unit:stop['price']}, coverage={p:coverage[p][i] for p in attendance[i]},
                               capacity_required=True, capacity=stop['capacity'], required=True,
                               access={key:'yes' for key in stop['access']}, open_windows=[stop['window']], valid_until=stop['until']))
        movement = stop.get('booking_service', {}).get('movement')
        if movement:
            activities[-1].update(end_place=movement['end_place'], transport_mode=movement['mode'],
                                  travel_seconds=movement['travel_seconds'], walking={p: movement['walking'] for p in attendance[i]})
    return dict(id=job['version'], now=now, horizon=[min(now,b['ready']),b['deadline']], participants=people,
                activities=activities, travel=travel, travel_complete=complete), [
                    dict(id=s['stop'], start=s['start']) for s in stops]


def evaluate_whole_trail(job, now):
    scenario, chosen = build_scenario(job, now)
    return evaluate_selection(job, now, scenario, chosen)


def evaluate_selection(job, now, scenario, chosen):
    # Both the original review and any shadow alternative must use the named legs.
    result = trips_module().evaluate(scenario, chosen)
    if result['feasible']:
        places, departures, _, expected = personal_routes(job)
        skipped_transfer = any(
            departures[leg['from_stop']] == places[leg['to_stop']] and (leg['seconds'] or leg['fare'] or leg['walking'])
            for leg in job['legs']
        )
        for person, indices in expected.items():
            # Ensure a feasible calendar used every leg approved for this particular visit sequence.
            # The planner may otherwise reuse a profile between repeated places.
            required = [i for i in indices or [] if departures[job['legs'][i]['from_stop']] != places[job['legs'][i]['to_stop']]]
            index = 0
            for row in result['routes'][person]:
                if row['id'] == 'same-place':
                    continue
                if index < len(required) and row['id'] == f"{person}:{required[index]}":
                    index += 1
                    continue
                if not row['id'].startswith(person + ':walk:'):
                    index = -1
                    break
                if index >= len(required):
                    continue
                leg = job['legs'][required[index]]
                binding = job['binding']
                path = [binding['origin_stop'], *[s['stop'] for s in binding['stops']], binding['return_stop']]
                # A private walk may replace a free, solo supplemental walking
                # connection to that visit. Shared seats and paid fares stay bound.
                dest = 'endpoint' if leg['to_stop'] == binding['return_stop'] else leg['to_stop']
                if (leg.get('passengers') == [person] and leg['fare'] == 0 and leg['mode'] == 'walk'
                        and (leg['from_stop'], leg['to_stop']) not in zip(path, path[1:])
                        and row['before'] == dest and row['to'] == places[leg['to_stop']]
                        and row['from'] != departures[leg['from_stop']]):
                    index += 1
            # Purchasing a personal fare requires that the reviewed route uses that exact ride once.
            member = next(m for m in job['people'] if m['id'] == person)
            selected = set(member['facts'].get('private_walks', []))
            current = {r['key'] for r in member['calendar'].get('private_walks', []) if r['observed'] <= now < r['until']}
            if not selected.issubset(current):
                result = dict(valid=True, feasible=False, unknown=True)
                break
            used = [row['id'] for row in result['routes'][person]]
            for ride in member['calendar'].get('private_walks', []):
                if ride.get('fare', 0) > 0 and used.count(f"{person}:walk:{ride['key']}") != 1:
                    index = -1
                    break
            if skipped_transfer or indices is None or index != len(required):
                result = dict(valid=True, feasible=False, unknown=True)
                break
    status = ('INVALID' if not result['valid'] else 'NEEDS_INFORMATION' if result['unknown']
              else 'FEASIBLE' if result['feasible'] else 'INFEASIBLE')
    return dict(status=status, proposal_only=True, actual_trips_called=True, trips_source_sha256=TRIPS_SHA256,
                result={k:result[k] for k in ('valid','feasible','unknown')})


def replan_reviewed_trail(job, now, node_limit=512):
    """Compare schedules only within the current, explicitly reviewed selection."""
    from hashlib import sha256
    from pathlib import Path
    source = Path(__file__).resolve().parent / 'itinerary' / 'planning.py'
    if sha256(source.read_bytes()).hexdigest() != '31c9d0a9a481ded15d314e46c28e7ea4664f36e6e356ec3f749cbb675f22518d':
        raise ValueError('Retained replanning source changed')
    from itinerary.planning import replan
    scenario, chosen = build_scenario(job, now)
    scenario['baseline'] = chosen
    plan = replan(scenario, node_limit=node_limit)
    result = plan['native_result']
    status = result['status']
    # A native search can reuse a same-place route. The application's named
    # passengers still need every exact transfer even when the baseline wins.
    if status in ('FEASIBLE', 'OPTIMAL') and evaluate_whole_trail(job, now)['status'] != 'FEASIBLE':
        return dict(status='NEEDS_INFORMATION', complete=False, certificate=None, nodes=plan['work']['native_reported_search_nodes'])
    return dict(status=status, complete=result.get('search', {}).get('complete', False),
                certificate=(plan['certificate'] or {}).get('kind'), nodes=plan['work']['native_reported_search_nodes'])
