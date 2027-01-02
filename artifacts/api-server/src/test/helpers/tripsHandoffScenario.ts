// Explicit Trips-owner fixture. The two travelers each declare their own
// calendar, endpoint, costs and measured travel. No production data defaults.
export function tripsHandoffScenario(viewer: string, peer: string, event: string, origin: string, place: string,
  clock: number, routeExpiry: number) {
  const party = [viewer, peer];
  const ready = clock + 90, deadline = clock + 2200;
  const participants = party.map(id => ({
    id, calendar_complete: true, recurrence_complete: true,
    origin: { place: origin, ready_at: ready, confirmed: true },
    endpoint: { place: origin, deadline, prep: 0, access: {} },
    budget: { USD: 1100 }, reserve: { USD: 100 }, requirements: [], modes: ['transit'],
    walk_limit: 1000, goals: { food: { target: 1, weight: 1 } }, commitments: [],
  }));
  const activities = [{ id: event, source_key: 'pde:' + event, starts: [clock + 600], duration: 600,
    place, attendees: party, price: { USD: 650 }, costs: { [viewer]: { USD: 400 }, [peer]: { USD: 250 } },
    coverage: Object.fromEntries(party.map(p => [p, { food: 1 }])), access: {}, required: false,
    capacity_required: true, capacity: 4, open_windows: [[clock + 600, clock + 1200]], valid_until: clock + 600 }];
  const travel = party.flatMap(person => [
    { id: person + ':out', from: origin, to: place, duration: 120, charge: 125 },
    { id: person + ':back', from: place, to: origin, duration: 350, charge: 175 },
  ].map(({ charge, ...leg }) => ({ ...leg, person, depart_from: ready, depart_until: deadline + 1,
    walking: 10, costs: { USD: person === viewer ? charge : 0 }, mode: 'transit', access: {}, valid_until: routeExpiry })));
  return { id: 'fixture-party', now: clock, horizon: [clock, deadline], travel_complete: true,
    participants, activities, travel, policy: { mode: 'optimize', epsilon: '1/20' } };
}
