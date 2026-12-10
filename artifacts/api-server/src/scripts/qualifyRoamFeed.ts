/** Offline replay of concrete Roam feed inputs. No retrieval, publication or network operations. */
import { readFileSync } from "node:fs";
import { rankRoamFeed } from "../services/roam/FeedRanking.js";

const path = process.argv[2];
if (!path)
  throw new Error(
    "Supply a JSON file containing an array of concrete feed inputs.",
  );
const cases: unknown = JSON.parse(readFileSync(path, "utf8"));
if (!Array.isArray(cases)) throw new TypeError("Expected an array of cases.");
process.stdout.write(JSON.stringify(cases.map(rankRoamFeed)) + "\n");
