/**
 * One Buddy webhook worker in its own process, for races and restarts. Not a test file.
 * argv: worker (current|previous), run, provider, start (epoch ms, the barrier), report (JSON).
 * Prints the reply as one JSON line.
 */
import { disputeFixture, type Report } from "./disputeFixture.ts";

const [worker, run, provider, start, report] = process.argv.slice(2) as [string, string, string, string, string];
const fixture = disputeFixture(run, provider);
await new Promise((r) => setTimeout(r, Math.max(0, Number(start) - Date.now())));
const reply = await (worker === "previous" ? fixture.previous : fixture.current)(JSON.parse(report) as Report);
process.stdout.write(JSON.stringify(reply) + "\n");
