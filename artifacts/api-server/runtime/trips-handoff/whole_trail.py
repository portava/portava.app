"""Evaluate the selected ordered visit chain using only its reviewed materials."""
from pde.handoff import TRIPS_SHA256, trips_module


def personal_routes(job, routes=None):
    binding, legs = job['binding'], job['legs']
    stops, crew = binding['stops'], job['attendees']
    visits = [binding['origin_stop'], *(s['stop'] for s in stops), binding['return_stop']]
    places = dict(zip(visits, [binding['origin'], *(s['place'] for s in stops), binding['origin']]))
    attendance = binding.get('stop_attendees', [crew] * len(stops))
    passengers = [leg.get('passengers', crew) for leg in legs]
    expected = {}
    departures = dict(places)
    for stop in stops:
        movement = stop.get('booking_service', {}).get('movement')
        if movement:
            departures[stop['stop']] = movement['end_place']
    positions = {v: i for i, v in enumerate(visits)}
    assigned_parties = binding.get('leg_passengers', [])
    for person in crew:
        sequence = [visits[0], *(s['stop'] for s, party in zip(stops, attendance) if person in party), visits[-1]]
        assigned = {(leg['from_stop'], leg['to_stop']): i for i, leg in enumerate(legs) if person in passengers[i]}
        path = []
        for src, dst in zip(sequence, sequence[1:]):
            if (src, dst) in assigned:
                path.append(assigned[src, dst])
                continue
            # Expand a through ride only at verification, after the ordinary
            # one-edge planner has been told that the gap is incomplete.
            lo, hi = positions[src], positions[dst]
            if routes is None or hi <= lo + 1 or len(assigned_parties) != len(visits) - 1:
                break
            hops = [(visits[k], visits[k+1]) for k in range(lo, hi)]
            if all(pair in assigned and person in assigned_parties[k] for k, pair in enumerate(hops, lo)):
                # Attending a moving service is separate from riding past a stop.
                if any(places[v] != departures[v] for v in visits[lo+1:hi]):
                    break
                path.extend(assigned[pair] for pair in hops)
                continue
            # No assigned seats in the gap. Require the actual selected free
            # walk to that occurrence, not just a matching pair of place IDs.
            before = 'endpoint' if dst == visits[-1] else dst
            if any(person in party for party in assigned_parties[lo:hi]):
                break
            if departures[src] != places[dst] and not any(
                    row['id'].startswith(person + ':walk:') and not any(row['costs'].values())
                    and row['from'] == departures[src] and row['to'] == places[dst] and row['before'] == before
                    for row in routes.get(person, [])):
                break
        else:
            if len(path) == sum(person in party for party in passengers):
                expected[person] = path
                continue
        expected[person] = None
    return places, departures, passengers, expected


def calendar_at_return(participant, travel, now):
    """A personal return can precede other commitments during the group's day.

    Verify that suffix separately from the return place and instant. Only
    current free personal connections can be reused here. A paid connection
    must still be accounted for exactly once by the reviewed selection.
    """
    endpoint = participant['endpoint']
    deadline = endpoint['deadline']
    commitments = participant['commitments']
    # Preserve the planner's full-calendar validation across the split.
    if len(commitments) > 128 or len({c['id'] for c in commitments}) != len(commitments):
        return
    later = [c for c in commitments if c['start'] >= deadline]
    if not later or deadline < now:
        return
    last = max(later, key=lambda c: c['end'])
    person = participant['id']
    after = dict(participant, commitments=later,
                 origin=dict(place=endpoint['place'], ready_at=deadline, confirmed=True),
                 endpoint=dict(place=last.get('end_place', last['place']), deadline=last['end'],
                               access=last.get('access', {})))
    walks = [r for r in travel if r['person'] == person and not any(r['costs'].values())]
    suffix = dict(id=person, now=now, horizon=[now, last['end']], participants=[after],
                  activities=[], travel=walks, travel_complete=False)
    checked = trips_module().evaluate(suffix, [])
    if not checked['feasible']:
        # An unproved onward connection cannot clear the earlier departure.
        participant['calendar_complete'] = False
        return
    participant['walk_limit'] -= checked['walking'][person]
    participant['commitments'] = [c for c in participant['commitments'] if c['start'] < deadline]


def shared_departures_fit(job, scenario, chosen, routes):
    """The latest pickup must still get every passenger to their next event."""
    due = {c['id']: c['start'] for c in chosen}
    arrivals = {}
    for p in scenario['participants']:
        person = p['id']
        for c in p['commitments']:
            arrivals[person, 'commitment:' + c['id']] = c['start'] - c.get('prep', 0)
        arrivals[person, 'endpoint'] = p['endpoint']['deadline'] - p['endpoint']['prep']
    for i, leg in enumerate(job['legs']):
        party = leg.get('passengers', job['attendees'])
        if len(party) < 2 or leg['mode'] == 'walk':
            continue
        rows = [(p, row) for p in party for row in routes[p] if row['id'] == f'{p}:{i}']
        if not rows:
            continue  # same-place transfers are checked separately
        leave = max(row['depart'] for _, row in rows)
        if len(rows) != len(party) or leave >= leg['depart_until']:
            return False
        for person, row in rows:
            before = row['before']
            limit = arrivals.get((person, before), due.get(before))
            if limit is None or leave + leg['seconds'] > limit:
                return False
    return True


def vehicle_window_conflict(job, scenario):
    """Prove a contradiction even with free, instantaneous private transfers.

    Fixed visits, mandatory vehicles and protected time alone can rule out
    the reviewed selection. Waiting is allowed, so the earliest compatible
    pickup never constrains a later vehicle more than a later pickup would.
    Finding room in this relaxation cannot prove a day feasible. Returns the
    kind of contradiction, or None.
    """
    b, now = job['binding'], scenario['now']
    if (b.get('until', now) <= now or any(stop['until'] <= now for stop in b['stops'])
            or any('observed' not in leg or not leg['observed'] <= now < leg['until'] for leg in job['legs'])):
        return None
    places, departures, passengers, paths = personal_routes(job, {})
    members = {p['id']: p for p in scenario['participants']}
    parties = b.get('stop_attendees', [job['attendees']] * len(b['stops']))
    # Seats that each join two consecutive visits of their passenger still
    # have to be used there, even when a gap between them was never quoted.
    for person, path in paths.items():
        sequence = [b['origin_stop'], *(s['stop'] for s, party in zip(b['stops'], parties) if person in party), b['return_stop']]
        hops = {pair: n for n, pair in enumerate(zip(sequence, sequence[1:]))}
        mine = sorted((hops.get((leg['from_stop'], leg['to_stop']), -1), i)
                      for i, leg in enumerate(job['legs']) if person in passengers[i])
        if path is None and mine and mine[0][0] >= 0 and len({n for n, _ in mine}) == len(mine):
            paths[person] = [i for _, i in mine]
    # Coverage and the start come from the confirmed facts. An unproved
    # onward connection after a personal return, or a start left open by an
    # elapsed entry elsewhere, changes nothing this relaxation relies on:
    # it never uses a start place, and no ride departs before the clock.
    for m in job['people']:
        f, native = m['facts'], m['calendar']
        usable = {w['key'] for w in native.get('private_walks', [])
                  if w['key'] in f.get('private_walks', []) and w['observed'] <= now < w['until']}
        start_key = f.get('private_origin_walk')
        if not (f['calendar_complete'] and native['complete'] and not native['unassigned_commitment']
                and f['recurrence_complete'] and native['recurrence_complete'] and f['origin_confirmed']
                and (not start_key or start_key in usable)):
            return None
    # A calendar import may be a required ride itself. Until an occurrence
    # link says otherwise, it stops the sweep below at that ride, and no
    # other kind of contradiction is claimed for the selection.
    imported = {i for i, (leg, party) in enumerate(zip(job['legs'], passengers)) if any(
        c['place'] == departures[leg['from_stop']] and c.get('end_place') == places[leg['to_stop']]
        and c['end'] - c['start'] == leg['seconds'] and leg['depart_from'] <= c['start'] < leg['depart_until']
        for person in party if person in members for c in members[person]['commitments'])}
    # Terms of a current reviewed stop that no personal fact can repair.
    for stop, party in zip(b['stops'], parties) if not imported else ():
        start, end = stop['start'], stop['start'] + stop['duration']
        movement = stop.get('booking_service', {}).get('movement')
        if (start < now or end > b['deadline'] or not (stop['window'][0] <= start and end <= stop['window'][1])
                or stop.get('capacity') is not None and stop['capacity'] < len(party)
                or movement and any(movement['mode'] not in members[p]['modes'] for p in party)):
            return 'stop terms'
    # Use occurrence indices, never place equality, for split and through rides.
    order = {key: i for i, key in enumerate(places)}
    visits = {}
    ready, due, busy, fixed = {}, {}, {}, {}
    for person in job['attendees']:
        p = members[person]
        clock = ready[person] = p['origin']['ready_at']
        endpoint = p['endpoint']
        due[person] = endpoint['deadline'] - endpoint['prep']
        visits[person] = [(order[s['stop']], s['start'], s['start'] + s['duration'])
                          for s, party in zip(b['stops'], parties) if person in party]
        fixed[person] = [(s['start'], s['start'] + s['duration'], 0, places[s['stop']], departures[s['stop']], True)
                         for s, party in zip(b['stops'], parties) if person in party]
        intervals = busy[person] = []
        for c in p['commitments']:
            if c['end'] <= clock or c['start'] >= endpoint['deadline']:
                continue
            if c['start'] < clock:
                # Inside an entry flagged as running at the confirmed start:
                # the traveler is busy until it ends. Anything else is open.
                if not (c.get('in_progress') and c['place'] == p['origin']['place'] and p['origin']['confirmed']):
                    return None
            elif c['end'] > endpoint['deadline']:
                continue  # spans the return: ambiguous, so it constrains nothing here
            intervals.append((c['start'] - c.get('prep', 0), c['end']))
            # As the planner reads it, a running entry starts at the clock without preparation.
            start, prep = (c['start'], c.get('prep', 0)) if c['start'] >= clock else (clock, 0)
            fixed[person].append((start, c['end'], prep, c['place'], c.get('end_place', c['place']), False))
    if any(m['id'] in paths and paths[m['id']] and not m['facts']['use_group_route']
           for m in job['people']):
        return None
    # A reviewed visit or the return that needs a traveler in two places at
    # once, or leaves no time to arrive and prepare. One stay at a single
    # place may serve both, identical records may be one obligation, and two
    # calendar entries alone only contradict each other: none is claimed.
    for person in job['attendees'] if not imported else ():
        endpoint = members[person]['endpoint']
        events = sorted(fixed[person])
        finish = (endpoint['deadline'], endpoint['deadline'], endpoint['prep'], endpoint['place'], endpoint['place'], True)
        for n, (start, end, _, src, dst, visit) in enumerate(events):
            for other in [*events[n + 1:], finish]:
                later, until, prep, origin, destination, required = other
                if not (visit or required):
                    continue
                if (start, end, src, dst) == (later, until, origin, destination):
                    continue
                same_stay = src == dst == origin == destination
                if other is not finish and end > later and not same_stay:
                    return 'fixed events'
                if dst != origin and end > later - prep:
                    return 'fixed events'

    legs = sorted(enumerate(job['legs']), key=lambda item: order[item[1]['from_stop']])
    for i, leg in legs:
        src, dst = leg['from_stop'], leg['to_stop']
        if leg['mode'] == 'walk' or departures[src] == places[dst] or leg['seconds'] <= 0:
            continue
        # A passenger whose own seats still need reconciliation adds nothing.
        # Each other passenger has to use this very vehicle.
        listed = passengers[i]
        riders = [person for person in listed if paths.get(person) is not None]
        if not listed or any(person not in paths for person in listed) or any(i not in paths[person] for person in riders):
            return None
        if not riders:
            continue
        if i in imported:
            return None
        if not imported and any(leg['mode'] not in members[person]['modes'] for person in riders):
            return 'vehicle mode'
        earliest, latest = leg['depart_from'], leg['depart_until'] - 1
        blocked = []
        for person in riders:
            earliest = max(earliest, ready[person])
            latest = min(latest, due[person] - leg['seconds'])
            for idx, start, end in visits[person]:
                if idx <= order[src]:
                    earliest = max(earliest, end)
                elif idx >= order[dst]:
                    latest = min(latest, start - leg['seconds'])
            blocked.extend(busy[person])
        # Equal arrival and prep-start, or departure and commitment-end,
        # are both allowed. The quoted departure upper bound is exclusive.
        for start, end in sorted(blocked):
            if earliest + leg['seconds'] <= start:
                break
            earliest = max(earliest, end)
        if earliest > latest:
            return 'vehicle window'
        for person in riders:
            ready[person] = earliest + leg['seconds']
    return None


def one_obligation(scenario, chosen):
    """Read identical records as one obligation, with the weaker preparation."""
    starts = {a['id']: a['start'] for a in chosen}
    people = []
    for p in scenario['participants']:
        visits = {(starts[a['id']], starts[a['id']] + a['duration'], a['place'], a.get('end_place', a['place']))
                  for a in scenario['activities'] if p['id'] in a['attendees'] and a['id'] in starts}
        kept = {}
        for c in p['commitments']:
            key = c['start'], c['end'], c['place'], c.get('end_place', c['place'])
            if key in visits or key in kept and kept[key].get('prep', 0) <= c.get('prep', 0):
                continue
            kept[key] = c
        people.append(dict(p, commitments=list(kept.values())))
    return dict(scenario, participants=people)


def ambiguous_overlap(scenario, chosen):
    starts = {a['id']: a['start'] for a in chosen}
    for p in scenario['participants']:
        obligations = set()
        for c in p['commitments']:
            if c['end'] <= p['origin']['ready_at']:
                continue
            key = c['start'], c['end'], c['place'], c.get('end_place', c['place'])
            if key in obligations:
                return True
            obligations.add(key)
        for a in scenario['activities']:
            if p['id'] in a['attendees'] and a['id'] in starts:
                start = starts[a['id']]
                if (start, start + a['duration'], a['place'], a.get('end_place', a['place'])) in obligations:
                    return True
    return False


def build_scenario(job, now):
    b = job['binding']
    stops, legs, shares = b['stops'], job['legs'], job['allocations']
    currency, crew, origin = b['currency'], job['attendees'], b['origin']
    attendance = b.get('stop_attendees', [crew for _ in stops])
    places, departures, passengers, expected = personal_routes(job)
    attended = {person: {s['stop']: s for s, party in zip(stops, attendance) if person in party}
                for person in crew}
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
        elapsed = [c for c in commitments if f['ready_at'] < c['end'] <= now]
        last_end = max((c['end'] for c in elapsed), default=None)
        located = all(c.get('end_place', c['place']) == (start or origin)
                      for c in elapsed if c['end'] == last_end)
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
                                       confirmed=f['origin_confirmed'] and located and (not start_key or start is not None)),
                           endpoint=dict(place=origin, deadline=min(f['deadline'], b['deadline']), prep=f['endpoint_prep'], access=f['endpoint_access']),
                           budget=budgets, reserve=reserves,
                           walk_limit=f['walk_limit'], modes=f['modes'], requirements=f['requirements'], goals=f['goals']))
        for walk in walks:
            travel.append(dict(id=f"{person}:walk:{walk['key']}", person=person,
                               **{'from':walk['from'], 'to':walk['to']}, mode=walk.get('mode','walk'), duration=walk['seconds'],
                               walking=walk['walking'], costs={walk.get('currency',currency):walk.get('fare',0)}, access=walk['access'], valid_until=walk['until'],
                               depart_from=walk['depart_from'], depart_until=walk['depart_until']))
        calendar_at_return(people[-1], travel, now)
        if not riding or not f['use_group_route']:
            continue
        for i, leg in enumerate(legs):
            if person not in passengers[i]:
                continue
            # A fare is bound to the visit occurrence, even if a later visit
            # has identical places. Arrival at the exact start is allowed.
            src = attended[person].get(leg['from_stop'])
            dst = attended[person].get(leg['to_stop'])
            lo, hi = leg['depart_from'], leg['depart_until']
            if src:
                lo = max(lo, src['start'] + src['duration'])
            if dst:
                hi = min(hi, dst['start'] - leg['seconds'] + 1)
            if lo >= hi:
                complete = False
                continue
            travel.append(dict(id=f"{person}:{i}", person=person, **{'from':departures[leg['from_stop']], 'to':places[leg['to_stop']]},
                               depart_from=lo, depart_until=hi, duration=leg['seconds'],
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


def private_routes_ok(job, now, routes, boarded=()):
    assigned = {p for leg in job['legs'] for p in leg.get('passengers', job['attendees'])}
    for member in job['people']:
        person = member['id']
        if person in assigned and not member['facts']['use_group_route']:
            return False
        selected = set(member['facts'].get('private_walks', []))
        offers = member['calendar'].get('private_walks', [])
        if not selected.issubset(r['key'] for r in offers if r['observed'] <= now < r['until']):
            return False
        used = [row['id'] for row in routes[person]]
        # A purchased personal ride cannot disappear, change owner or be used twice.
        for r in offers:
            if not r.get('fare', 0):
                continue
            rid = f"{person}:walk:{r['key']}"
            if (r.get('payer') != person or r.get('passengers') != [person] or not r.get('receipt')
                    or not r.get('provider') or used.count(rid) + (rid in boarded) != 1):
                return False
    return True


def walking_connections(private):
    """Compose two selected free walks at a waypoint, with no implicit waiting."""
    free = [r for r in private if not any(r['costs'].values())]
    result = list(free)
    for first in free:
        for second in free:
            if len(result) >= min(512, len(free) + 32):
                return result
            if (first['person'] != second['person'] or first['mode'] != 'walk' or second['mode'] != 'walk'
                    or first['to'] != second['from'] or first['from'] == second['to']):
                continue
            # Shift the onward window back to the first departure. Never infer
            # an accessibility feature from just one part of the connection.
            lo = max(first['depart_from'], second['depart_from'] - first['duration'])
            hi = min(first['depart_until'], second['depart_until'] - first['duration'])
            if lo < hi:
                access = {k: v for k, v in first['access'].items() if second['access'].get(k) == v}
                result.append(dict(first, id=f'connection:{len(result)}', to=second['to'], access=access,
                                   duration=first['duration'] + second['duration'],
                                   walking=first['walking'] + second['walking'], depart_from=lo, depart_until=hi,
                                   valid_until=min(first['valid_until'], second['valid_until'])))
    return result


def pickup_times(profile, riders, connections, fixed, prior):
    """Try actual arrivals at the pickup before other points in the quoted window."""
    lo = max(profile['depart_from'], *(p['origin']['ready_at'] for p in riders))
    hi = profile['depart_until']
    seconds = profile['duration']
    preferred = lo
    times = {lo}
    conflicts = []
    for p in riders:
        hi = min(hi, p['endpoint']['deadline'] - p['endpoint']['prep'] - seconds + 1)
        ready = [(p['origin']['place'], p['origin']['ready_at'])]
        for ride in prior:
            if p['id'] in ride['attendees']:
                ready.extend((ride['end_place'], t + ride['duration']) for t in ride['starts'])
        for c in p['commitments'] + fixed[p['id']]:
            conflicts.append((c['start'] - c.get('prep', 0), c['end']))
            ready.append((c.get('end_place', c['place']), c['end']))
        arrivals = {t for place, t in ready if place == profile['from']}
        for route in connections:
            if route['person'] == p['id'] and route['to'] == profile['from']:
                arrivals.update(max(t, route['depart_from']) + route['duration']
                                for place, t in ready if place == route['from'] and t < route['depart_until'])
        if arrivals:
            preferred = max(preferred, min(arrivals))
            times.update(arrivals)
    order = sorted(times, key=lambda t: (t < preferred, t))
    return [t for t in order if lo <= t < hi and
            all(t >= end or t + seconds <= start for start, end in conflicts)][:16]


def verify_boarding(job, scenario, chosen):
    """Use the retained planner's shared transport activities for booked vehicles.

    Its ordinary transfer picks just one edge per gap. When that skips a seat
    or a connection, a fixed ride gives the planner an explicit pickup to reach.
    Each passenger boards together. Private movements remain personal routes.
    """
    from itertools import product, islice
    places, departures, passengers, expected = personal_routes(job, {})
    if None in expected.values():
        return False
    profiles = {r['id']: r for r in scenario['travel']}
    private = [r for r in profiles.values() if r['id'].startswith(r['person'] + ':walk:')]
    if not private and None not in personal_routes(job)[3].values():
        return False
    connections = walking_connections(private)
    people = {p['id']: dict(p, reserve=p['reserve'].copy()) for p in scenario['participants']}
    fixed = {p: [] for p in people}
    starts_by_id = {c['id']: c['start'] for c in chosen}
    for activity in scenario['activities']:
        if activity['id'] in starts_by_id:
            for person in activity['attendees']:
                fixed[person].append(dict(place=activity['place'], end_place=activity.get('end_place', activity['place']),
                                          start=starts_by_id[activity['id']], end=starts_by_id[activity['id']]+activity['duration']))
    rides = []
    # A faster paid personal ride could otherwise win every repeated crossing.
    # Take each reviewed ticket out of the reusable profiles and board it once.
    tickets = set()
    for r in private:
        if not any(r['costs'].values()):
            continue
        person = r['person']
        starts = pickup_times(r, [people[person]], connections, fixed, rides)
        if not starts:
            return False
        tickets.add(r['id'])
        rides.append(dict(id=r['id'], place=r['from'], end_place=r['to'], starts=starts,
                          duration=r['duration'], transport_mode=r['mode'], attendees=[person],
                          access=r['access'], walking={person: r['walking']}, costs={person: r['costs']},
                          price=r['costs'], valid_until=r['valid_until'], required=True))
    approaches = connections + [r for r in private if any(r['costs'].values())]
    ride_ids = {}
    optional_walks = set()
    visits = list(places)
    adjacent = set(zip(visits, visits[1:]))
    for i, leg in enumerate(job['legs']):
        party = passengers[i]
        if departures[leg['from_stop']] == places[leg['to_stop']]:
            if leg['seconds'] or leg['fare'] or leg['walking']:
                return False
            continue
        if (len(party) == 1 and leg['mode'] == 'walk' and not leg['fare']
                and (leg['from_stop'], leg['to_stop']) not in adjacent):
            rid = f'{party[0]}:{i}'
            if rid in profiles:
                connections.append(profiles[rid])
                optional_walks.add(rid)
            continue
        # Never reconstruct a declined, missing or expired route from raw terms.
        if (not party or not leg['seconds'] or leg['party'] != len(party)
                or any(f'{person}:{i}' not in profiles for person in party)):
            return False
        unit = leg['currency']
        shares = job['allocations'][len(job['binding']['stops']) + i]
        # The activity now carries the entire allocation, including sponsors.
        for payer, amount in shares.items():
            if amount and payer not in party:
                people[payer]['reserve'][unit] -= amount
        # A free walk may start independently for each walker. Every vehicle
        # has a single boarding time within the intersection of rider windows.
        groups = [[p] for p in party] if leg['mode'] == 'walk' and not leg['fare'] else [party]
        for n, group in enumerate(groups):
            shared = [profiles[f'{p}:{i}'] for p in group]
            profile = dict(shared[0], depart_from=max(r['depart_from'] for r in shared),
                           depart_until=min(r['depart_until'] for r in shared))
            starts = pickup_times(profile, [people[p] for p in group], approaches, fixed, rides)
            if not starts:
                return False
            rid = f'ride:{i}:{n}'
            for p in group:
                ride_ids[p, i] = rid
            rides.append(dict(id=rid, place=profile['from'], end_place=profile['to'], starts=starts,
                              duration=leg['seconds'], transport_mode=leg['mode'], attendees=group,
                              capacity_required=True, capacity=leg.get('capacity', leg['party']),
                              access=leg['access'], walking={p: leg['walking'] for p in group},
                              costs={p: {unit: amount} for p, amount in shares.items()},
                              price={unit: leg['fare']}, valid_until=leg['until'], required=True))
    # A rider passing through a waypoint still has to board in order.
    by_id = {r['id']: r for r in rides}
    for person, path in expected.items():
        ids = [ride_ids[person, i] for i in path if (person, i) in ride_ids]
        for prior, later in zip(ids, ids[1:]):
            prerequisites = by_id[later].setdefault('requires', [])
            if prior not in prerequisites:
                prerequisites.append(prior)
    activities = scenario['activities'] + rides
    if not rides or len(activities) > 24:
        return False
    model = dict(scenario, activities=activities, travel=connections, participants=list(people.values()))
    # Try the most flexible departure first at each fixed combination. Keep
    # the same hard work limit even when many private connections are present.
    rides.sort(key=lambda r: len(r['starts']))
    for times in islice(product(*(r['starts'] for r in rides)), 32):
        boarded = [dict(id=r['id'], start=t) for r, t in zip(rides, times)]
        result = trips_module().evaluate(model, chosen + boarded)
        if result['feasible'] and private_routes_ok(job, scenario['now'], result['routes'], tickets):
            used = [r['id'] for rows in result['routes'].values() for r in rows if r['id'] in optional_walks]
            if len(used) == len(set(used)):
                return True
    return False


def evaluate_whole_trail(job, now):
    scenario, chosen = build_scenario(job, now)
    result, _ = evaluate_selection(job, now, scenario, chosen)
    return result


def reviewed_routes_ok(job, routes):
    places, departures, passengers, expected = personal_routes(job, routes)
    visits = list(places)
    adjacent = set(zip(visits, visits[1:]))
    for i, leg in enumerate(job['legs']):
        if (departures[leg['from_stop']] == places[leg['to_stop']] and
                (leg['seconds'] or leg['fare'] or leg['walking'])):
            return False
    for person, path in expected.items():
        if path is None:
            return False
        used = [row['id'] for row in routes[person]
                if row['id'] != 'same-place' and not row['id'].startswith(person + ':walk:')]
        required = []
        for i in path:
            leg = job['legs'][i]
            src, dst = leg['from_stop'], leg['to_stop']
            if departures[src] == places[dst]:
                continue
            # The planner has verified every actual movement, including private
            # commitments ending at the rejoin. Only a free solo supplemental
            # walk can be omitted. No shared seat or paid fare can disappear.
            rid = f'{person}:{i}'
            if (rid not in used and passengers[i] == [person] and not leg['fare']
                    and leg['mode'] == 'walk' and (src, dst) not in adjacent):
                continue
            required.append(rid)
        if used != required:
            return False
    return True


def evaluate_selection(job, now, scenario, chosen):
    # Both the original review and any shadow alternative must use the named legs.
    result = trips_module().evaluate(scenario, chosen)
    if result['feasible'] and not (
            reviewed_routes_ok(job, result['routes']) and private_routes_ok(job, now, result['routes'])
            and shared_departures_fit(job, scenario, chosen, result['routes'])):
        result = dict(valid=True, feasible=False, unknown=True)
    # A missing edge may be a personal connection to a reviewed vehicle.
    # Only a positive proof can change the answer. Exhaustion proves nothing.
    boarded = False
    if result['valid'] and not result['feasible'] and all(
            r.startswith(('ROUTE_UNVERIFIED:', 'NO_FEASIBLE_ROUTE:', 'RESOURCE_LIMIT:'))
            for r in result.get('reasons', [])):
        boarded = verify_boarding(job, scenario, chosen)
        if boarded:
            result = dict(valid=True, feasible=True, unknown=False)
    if result['valid'] and not result['feasible']:
        if ambiguous_overlap(scenario, chosen):
            # Two identical records may describe one obligation. Only a
            # contradiction that survives that reading is certain.
            certain = vehicle_window_conflict(job, one_obligation(scenario, chosen))
            result = dict(valid=True, feasible=False, unknown=not certain)
        elif result['unknown'] and vehicle_window_conflict(job, scenario):
            result = dict(valid=True, feasible=False, unknown=False)
    status = ('INVALID' if not result['valid'] else 'NEEDS_INFORMATION' if result['unknown']
              else 'FEASIBLE' if result['feasible'] else 'INFEASIBLE')
    return dict(status=status, proposal_only=True, actual_trips_called=True, trips_source_sha256=TRIPS_SHA256,
                result={k:result[k] for k in ('valid','feasible','unknown')}), boarded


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
    exact, boarded = evaluate_selection(job, now, scenario, chosen)
    ambiguous = ambiguous_overlap(scenario, chosen)
    if (exact['status'] == 'INFEASIBLE' and (status in ('NEEDS_INFORMATION', 'OPTIMAL', 'FEASIBLE') or ambiguous)
            and vehicle_window_conflict(job, one_obligation(scenario, chosen) if ambiguous else scenario)):
        # A conflict between required appointments and a fixed quote does
        # not certify that the native route search completed.
        return dict(status='INFEASIBLE', complete=False, certificate=None, nodes=plan['work']['native_reported_search_nodes'])
    if boarded:
        # A witnessed fixed selection has no certificate of optimality.
        return dict(status='FEASIBLE', complete=False, certificate=None, nodes=plan['work']['native_reported_search_nodes'])
    if ((status in ('FEASIBLE', 'OPTIMAL') and exact['status'] != 'FEASIBLE')
            or (status == 'INFEASIBLE' and ambiguous)):
        return dict(status='NEEDS_INFORMATION', complete=False, certificate=None, nodes=plan['work']['native_reported_search_nodes'])
    return dict(status=status, complete=result.get('search', {}).get('complete', False),
                certificate=(plan['certificate'] or {}).get('kind'), nodes=plan['work']['native_reported_search_nodes'])
