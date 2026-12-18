// Loaded with --import into every harness process. Refuses any outbound
// connection that is not loopback, and any DNS lookup for a non-local name.
// A refused attempt is printed to stderr as NETWORK-REFUSED and fails the run.
import net from "node:net";
import dns from "node:dns";

const local = (h) => h == null || h === "" || h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || String(h).startsWith("/");
function refuse(what) {
  process.stderr.write(`NETWORK-REFUSED ${what}\n`);
  const e = new Error("NETWORK-REFUSED " + what);
  e.code = "EHARNESSNET";
  throw e;
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = args[0];
  let host, path;
  if (o && typeof o === "object" && !Array.isArray(o)) { host = o.host; path = o.path; }
  else if (typeof o === "number") host = typeof args[1] === "string" ? args[1] : "localhost";
  else if (typeof o === "string") path = o;
  if (!path && !local(host)) refuse("connect " + host);
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (name, ...rest) {
  if (!local(name)) refuse("dns " + name);
  return lookup.call(this, name, ...rest);
};
const f = globalThis.fetch;
globalThis.fetch = (input, opts) => {
  const u = new URL(String(input instanceof Request ? input.url : input));
  if (!local(u.hostname)) refuse("fetch " + u.hostname);
  return f(input, opts);
};
