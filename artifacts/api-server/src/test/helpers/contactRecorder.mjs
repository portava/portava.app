/**
 * Preloaded (`node --import`) into a script under test. It lets the script reach
 * only the ports that the test opened on 127.0.0.1, and writes down every attempt
 * to reach anything, every load of supabase-js and every client that is built.
 * So "nothing was contacted" is read from a record and not from an exit code, and
 * a broken guard still reaches nothing.
 *
 *   CONTACT_LOG    the file to write into; without it this module refuses to run
 *   CONTACT_PORTS  the ports that may be reached, separated by commas
 */
import { appendFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";
import process from "node:process";

const LOG = process.env.CONTACT_LOG;
if (!LOG) { console.error("contactRecorder: CONTACT_LOG is not set"); process.exit(3); }
const PORTS = new Set((process.env.CONTACT_PORTS ?? "").split(",").filter(Boolean));

function record(kind, target) { appendFileSync(LOG, `${kind} ${target}\n`); }
record("recording", "started"); // an empty record would mean that this module never ran
function blocked(kind, target) { return new Error(`contactRecorder blocked ${kind} ${target}`); }
function isOpen(host, port) { return (host === "127.0.0.1" || host === "localhost") && PORTS.has(String(port)); }

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const to = typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
  const host = to.host ?? "localhost";
  const target = to.path ?? `${host}:${to.port}`;
  record("connect", target);
  if (to.path === undefined && isOpen(host, to.port)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(blocked("connect", target)));
  return this;
};

// A server that the script starts itself is part of the script.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  this.once("listening", () => { const at = this.address(); if (at && typeof at === "object") PORTS.add(String(at.port)); });
  return listen.apply(this, args);
};

dgram.Socket.prototype.send = function (...args) {
  const target = args.slice(1).filter((a) => typeof a !== "function").join(" ");
  record("udp", target);
  throw blocked("udp", target);
};

for (const [module, promised] of [[dns, false], [dns.promises, true], [dns.Resolver.prototype, false], [dns.promises.Resolver.prototype, true]]) {
  for (const name of ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveSrv", "resolveTxt", "reverse"]) {
    const original = module[name];
    if (typeof original !== "function") continue;
    module[name] = function (host, ...rest) {
      if (host === "localhost" || net.isIP(host)) return original.call(this, host, ...rest); // asks nobody
      record("dns", host);
      if (promised) return Promise.reject(blocked("dns", host));
      process.nextTick(() => rest.at(-1)(blocked("dns", host)));
    };
  }
}
syncBuiltinESMExports(); // or `import { lookup } from "node:dns"` would still get the original

const realFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = new URL(typeof input === "object" && "url" in input ? input.url : String(input));
  record("fetch", `${init?.method ?? input.method ?? "GET"} ${url.origin}${url.pathname}`);
  if (!isOpen(url.hostname, url.port)) throw blocked("fetch", url.origin);
  return realFetch(input, init);
};

// Whoever imports supabase-js gets it through this module, which writes that down.
const RECORDED = "contact-recorder:supabase-js";
globalThis[Symbol.for("contactRecorder")] = record;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "@supabase/supabase-js") return next(specifier, context);
    if (context.parentURL !== RECORDED) return { url: RECORDED, format: "module", shortCircuit: true };
    return next(specifier, { ...context, parentURL: import.meta.url });
  },
  load(url, context, next) {
    if (url !== RECORDED) return next(url, context);
    return { format: "module", shortCircuit: true, source: `
      import { createClient as build } from "@supabase/supabase-js";
      export * from "@supabase/supabase-js";
      const record = globalThis[Symbol.for("contactRecorder")];
      record("load", "supabase-js");
      export const createClient = (url, ...rest) => { record("client", url); return build(url, ...rest); };
    ` };
  },
});
