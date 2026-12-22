// No evaluation entry point until all command and observation mappings are reviewed.
import assert from 'node:assert/strict';
import { environment } from './environment.mjs';
import { ordinary } from './ordinary.mjs';

export function journey({interrupt='after'}={}) {
  assert.ok(['before','after'].includes(interrupt));
  let env,actions,tick=0;
  // advance precedes *every* operation including restart. Defer the SQL
  // write until we know whether it must happen with the API process dead.
  async function sync() {
    if (env.now!==tick) await env.advance(tick);
  }
  return {
    async setup(fixture,params) {
      assert.ok(!env,'Journey already initialized');
      env=await environment();
      try { actions=await ordinary(env,fixture,params); }
      catch (e) { await env.close(); throw e; }
    },
    async advance(next) {
      assert.ok(Number.isSafeInteger(next) && next>=tick,'invalid or backwards tick');
      tick=next;
    },
    async command(cmd) { await sync(); return actions.command(cmd); },
    async concurrent(cmds) { await sync(); return actions.concurrent(cmds); },
    async crash(cmd,phase=interrupt) {
      assert.ok(['before','after'].includes(phase));
      await sync();
      await (await actions.prepare(cmd))(phase);
    },
    async restart() { await env.restart(tick); },
    async observe() { await sync(); return actions.observe(); },
    async teardown() { await env?.close(); },
  };
}
