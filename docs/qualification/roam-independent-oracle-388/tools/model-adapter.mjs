// An adapter backed by the reference model itself. It exists only so the
// package can test its own harness (tools/selftest.mjs) and so an evaluator has
// a worked example of the adapter contract. It is not evidence about the product.
//
// options.order   'first' | 'last'   which serial order a simultaneous step takes
// options.crash   'committed' | 'not_committed'
// options.mutant  name of a deliberately wrong rule (see model/roam-model.mjs)

import { createWorld, apply, advance, observe } from '../model/roam-model.mjs';

export function createAdapter(options = {}) {
  let w = null;
  return {
    async setup(fixture, params) {
      w = createWorld(fixture, { ...params, ...(options.mutant ? { MUTANT: options.mutant } : {}), ...(options.params ?? {}) });
    },
    async advance(to) {
      if (to > w.now) advance(w, to);
    },
    async command(cmd) {
      return apply(w, cmd);
    },
    async concurrent(cmds) {
      const order = cmds.map((_, i) => i);
      if (options.order === 'last') order.reverse();
      const replies = new Array(cmds.length);
      for (const i of order) replies[i] = apply(w, cmds[i]);
      return replies;
    },
    async crash(cmd) {
      if (options.crash === 'committed') apply(w, cmd);
    },
    async restart() {},
    async observe() {
      return observe(w);
    },
    async teardown() {},
  };
}
