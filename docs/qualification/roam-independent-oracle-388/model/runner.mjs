// Runs a journey against the reference model and produces its expected
// history, including every legal serial outcome of a simultaneous step and
// both legal outcomes of a process death (R-80..R-83).

import { createWorld, clone, apply, advance, observe, MODEL_VERSION } from './roam-model.mjs';

function permutations(n) {
  const out = [];
  const go = (rest, acc) => {
    if (!rest.length) return out.push(acc);
    rest.forEach((x, i) => go([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, x]));
  };
  go([...Array(n).keys()], []);
  return out;
}

function get(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function checkAsserts(journey, i, asserts, ctx, where) {
  for (const [path, want] of Object.entries(asserts ?? {})) {
    const got = get(ctx, path);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(
        `${journey.id} step ${i} ${where}: author expectation ${path} = ${JSON.stringify(want)} but model gives ${JSON.stringify(got)}`,
      );
    }
  }
}

const OUTCOME_IDS = 'abcdefghijklmnopqrstuvwxyz';

function runFrom(journey, world, i0) {
  const nodes = [];
  for (let i = i0; i < journey.steps.length; i++) {
    const step = journey.steps[i];
    if (step.at != null) advance(world, step.at);
    const base = { i: i + 1, at: world.now };
    if (step.note) base.note = step.note;
    if (step.unscored) base.unscored_step = step.unscored;
    if (step.assert) base.author_assert = step.assert;

    if (step.cmd) {
      const reply = apply(world, step.cmd);
      const obs = observe(world);
      checkAsserts(journey, i + 1, step.assert, { reply, obs }, 'deterministic');
      nodes.push({ ...base, kind: 'command', cmd: step.cmd, expect: { reply, obs } });
      continue;
    }

    if (step.restart) {
      // The process is stopped and started with no command in flight.
      const obs = observe(world);
      checkAsserts(journey, i + 1, step.assert, { obs }, 'restart');
      nodes.push({ ...base, kind: 'restart', expect: { obs } });
      continue;
    }

    if (step.concurrent) {
      const cmds = step.concurrent;
      const groups = new Map();
      for (const order of permutations(cmds.length)) {
        const w = clone(world);
        const replies = new Array(cmds.length);
        for (const idx of order) replies[idx] = apply(w, cmds[idx]);
        const obs = observe(w);
        const sig = JSON.stringify({ replies, obs });
        if (!groups.has(sig)) groups.set(sig, { orders: [], replies, obs, world: w });
        groups.get(sig).orders.push(order.map((x) => x + 1));
      }
      const outcomes = [...groups.values()].map((g, n) => {
        checkAsserts(journey, i + 1, step.assert, { replies: g.replies, obs: g.obs }, `serial order ${JSON.stringify(g.orders[0])}`);
        return { id: OUTCOME_IDS[n], serial_orders: g.orders, replies: g.replies, obs: g.obs, then: runFrom(journey, g.world, i + 1) };
      });
      if (step.outcomes != null && outcomes.length !== step.outcomes) {
        throw new Error(`${journey.id} step ${i + 1}: author expected ${step.outcomes} distinct outcomes, model gives ${outcomes.length}`);
      }
      nodes.push({ ...base, kind: 'concurrent', cmds, author_outcome_count: step.outcomes ?? null, outcomes });
      return nodes;
    }

    if (step.crash) {
      // The process dies while handling the command and is restarted. The
      // caller never receives a reply. Either nothing was committed or the
      // whole command was; no third state is legal.
      const notDone = clone(world);
      const done = clone(world);
      apply(done, step.crash);
      const outcomes = [
        ['not_committed', notDone],
        ['committed', done],
      ].map(([id, w]) => {
        const obs = observe(w);
        checkAsserts(journey, i + 1, step.assert, { obs }, id);
        return { id, obs, then: runFrom(journey, w, i + 1) };
      });
      nodes.push({ ...base, kind: 'crash', cmd: step.crash, discriminator: step.discriminator ?? 'observation after restart', outcomes });
      return nodes;
    }
    throw new Error(`${journey.id} step ${i + 1}: unknown step kind`);
  }
  return nodes;
}

export function runJourney(journey) {
  const world = createWorld(journey.fixture, journey.params);
  const initial = observe(world);
  const steps = runFrom(journey, world, 0);
  return {
    journey: journey.id,
    title: journey.title,
    scoring: journey.scoring ?? 'scored',
    tags: journey.tags ?? [],
    requirements: journey.requirements ?? [],
    model_version: MODEL_VERSION,
    params: world.params,
    fixture: journey.fixture,
    initial,
    steps,
  };
}

// Flat list of root-to-leaf paths, used for the readable histories and counts.
export function paths(nodes, prefix = [], label = '') {
  const out = [];
  const acc = [...prefix];
  for (const n of nodes) {
    if (n.kind === 'concurrent' || n.kind === 'crash') {
      for (const o of n.outcomes) out.push(...paths(o.then, [...acc, { ...n, chosen: o }], `${label}${n.i}${o.id === 'not_committed' ? 'n' : o.id === 'committed' ? 'c' : o.id}`));
      return out;
    }
    acc.push(n);
  }
  out.push({ label: label || '-', nodes: acc });
  return out;
}
