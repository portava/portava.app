/**
 * localTarget.mjs — would this process write only to this machine?
 *
 * The decision behind localTargetGuard.mjs, kept apart from its exit so that a
 * test can call it. It looks at the values it is given and at nothing else.
 *
 * Plain JavaScript, for the reason ciSupabaseGuard.d.mts gives: a script that is
 * started by a bare `node` must be able to import it.
 */
import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { PRODUCTION_SUPABASE_REF, namesProduction } from "./deploymentEnvironment.ts";

const WEB = ["http:", "https:"];

/**
 * The addresses the scripts read themselves. SUPABASE_URL is always needed. The
 * others may be missing, but not empty: a script would use the empty one.
 *
 * A script that reads another address adds it here. localTargetGuard.test.ts
 * fails when a guarded script reads a variable that nobody has judged.
 */
export const SCRIPT_ADDRESSES = ["SUPABASE_URL", "API_BASE", "SMOKE_API_BASE"];

/** What the app reads as well when a script loads it. There, empty means not used. */
export const APP_ADDRESSES = {
  EXPO_PUBLIC_SUPABASE_URL: WEB,
  DATABASE_URL: ["postgres:", "postgresql:"],
  REDIS_URL: ["redis:", "rediss:"],
};

/** Under any other name, these values can only lead to a hosted project or to a database. */
const HOSTED_PROJECT = /\.supabase\.(?:co|com|in|net)\b/i;
const DATABASE_ADDRESS = /^\s*(postgres(?:ql)?|rediss?):\/\//i;
const SUPABASE_KEY_NAME = /SUPABASE\w*KEY/i;

const PRODUCTION = "this is the PRODUCTION project";

/** 0.0.0.0, a container host and a machine in the network are not on this list: a real server may answer there. */
function isThisMachine(hostname) {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || (isIPv4(host) && host.startsWith("127."));
}

/** null when the address leads to this machine, otherwise what is wrong with it. Never quotes it. */
export function addressFault(address, protocols = WEB) {
  if (address === undefined) return "not set";
  if (address.trim() === "") return "empty";
  if (namesProduction(address)) return PRODUCTION;
  // Readers of an address disagree about these, so what is judged here could differ from what is contacted.
  if (/[\s\\]/.test(address)) return "contains white space or a backslash";
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url === null || !protocols.includes(url.protocol)) {
    return `not an address that starts with ${protocols.map((p) => `${p}//`).join(" or ")}`;
  }
  if (!isThisMachine(url.hostname)) return "not an address of this machine";
  if (HOSTED_PROJECT.test(address)) return "names a hosted Supabase project behind this machine";
  // PostgreSQL takes the host from these instead, when they are there.
  if (["host", "hostaddr", "service"].some((name) => url.searchParams.has(name))) return "names a second host";
  return null;
}

/** The two keys that every stack of the Supabase CLI starts with. They are constants of the CLI, not secrets. */
const CLI_KEYS = ["publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH", "secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz"].map((k) => `sb_${k}`);

/**
 * An sb_ key ends in a checksum over the project it was made for, so the key of a
 * known project can be recognised. A self-hosted stack calls itself supabase-self-hosted.
 */
function isKeyOf(project, key) {
  return createHash("sha256").update(`${project}|${key.slice(0, -9)}`).digest("base64url").slice(0, 8) === key.slice(-8);
}

/**
 * null when the key names no hosted project, otherwise what is wrong with it. It
 * is judged as well because localhost can be a tunnel to a hosted project.
 */
export function keyFault(value) {
  const key = value.trim();
  const ofProduction = "a key of the PRODUCTION project";
  if (key.startsWith("sb_")) {
    if (CLI_KEYS.includes(key) || isKeyOf("supabase-self-hosted", key)) return null;
    return isKeyOf(PRODUCTION_SUPABASE_REF, key) ? ofProduction : "a key of a hosted project";
  }
  if (!key.startsWith("eyJ")) return null; // "dummy" and the like, which no project accepts
  let claims;
  try {
    claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
  } catch {
    return "a key that cannot be read, so its project is unknown";
  }
  const text = JSON.stringify(claims);
  if (namesProduction(text)) return ofProduction;
  return claims?.ref !== undefined || HOSTED_PROJECT.test(text) ? "a key of a hosted project" : null;
}

/**
 * With this switched on, Node sends every request through the proxy the
 * environment names, those for localhost too. "localhost" is then the machine of
 * the proxy. Returns the name of what switches it on, or null.
 */
function proxySwitch(env, nodeOptions) {
  if (!["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"].some((name) => env[name])) return null;
  if (env.NODE_USE_ENV_PROXY) return "NODE_USE_ENV_PROXY";
  if (/--use-env-proxy\b/.test(env.NODE_OPTIONS ?? "")) return "NODE_OPTIONS";
  return nodeOptions.some((option) => option.startsWith("--use-env-proxy")) ? "--use-env-proxy" : null;
}

/**
 * null when everything this process could write to is on this machine, otherwise
 * the message that says what is not. It names variables and arguments, and never
 * prints a value: an address can hold a password. `nodeOptions` are the options
 * that Node itself was started with.
 */
export function localTargetRefusal(env, args, nodeOptions = []) {
  const faults = [];
  const judge = (name, fault) => { if (fault !== null) faults.push(`  ${name}: ${fault}.`); };

  for (const name of SCRIPT_ADDRESSES) {
    if (name === "SUPABASE_URL" || env[name] !== undefined) judge(name, addressFault(env[name]));
  }
  for (const [name, value] of Object.entries(env)) {
    if (!value || SCRIPT_ADDRESSES.includes(name) || /^no_proxy$/i.test(name)) continue;
    const database = DATABASE_ADDRESS.exec(value)?.[1];
    if (Object.hasOwn(APP_ADDRESSES, name)) judge(name, addressFault(value, APP_ADDRESSES[name]));
    else if (SUPABASE_KEY_NAME.test(name)) judge(name, keyFault(value));
    else if (HOSTED_PROJECT.test(value)) judge(name, namesProduction(value) ? PRODUCTION : "a hosted Supabase project");
    else if (database) judge(name, addressFault(value, [`${database.toLowerCase()}:`]));
  }
  // An option such as --keep is not an address. Everything else is taken for one, so no script has to say which it is.
  args.forEach((arg, i) => { if (!/^--[a-z-]*$/.test(arg)) judge(`argument ${i + 1}`, addressFault(arg)); });
  const proxy = proxySwitch(env, nodeOptions);
  if (proxy !== null) judge(proxy, "sends every request through a proxy, which can be on another machine");

  if (faults.length === 0) return null;
  return [
    "[localTargetGuard] REFUSED. This script writes test data, so it runs only against a database and an API server on this machine.",
    ...faults,
    "Allowed are addresses with the host localhost, 127.0.0.1 or [::1], and the keys of a local Supabase stack.",
    "Nothing was contacted. The values are not shown here, because an address can hold a password.",
  ].join("\n");
}
