import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { occurrenceJoinView } from "../services/roam/OccurrenceAvailability.js";

const path = process.argv[2];
if (!path) throw new Error("Supply a JSON Lines file containing authorized occurrence snapshots.");
const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
for await (const line of lines) {
  const { plan, actor, party, now } = JSON.parse(line);
  const view = occurrenceJoinView(plan, actor, party, now);
  if (!process.stdout.write(JSON.stringify(view) + "\n")) await once(process.stdout, "drain");
}
