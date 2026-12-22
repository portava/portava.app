import { after, before } from "node:test";

// Opt in only inside synthetic deletion suites. Never set the switch in a
// workflow, a server bootstrap or the environment of the developer's shell.
export function enableSyntheticDeletion() {
  const previous = process.env.ACCOUNT_PERMANENT_DELETION_ENABLED;
  before(() => { process.env.ACCOUNT_PERMANENT_DELETION_ENABLED = "true"; });
  after(() => {
    if (previous === undefined) delete process.env.ACCOUNT_PERMANENT_DELETION_ENABLED;
    else process.env.ACCOUNT_PERMANENT_DELETION_ENABLED = previous;
  });
}
