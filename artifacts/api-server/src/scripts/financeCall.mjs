// What settle-dispute, write-off-debt, write-off-fare-loss, repeat-refund and give-up-refund share: reading the arguments and asking the API once.
export const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const REF = /^[\w.:-]{1,255}$/;
const MINOR = /^[0-9]{1,15}$/;

/** `text` describes the arguments. `allowed` names each option and says what it takes: "reason", "minor" or "uuid". */
export function command(text, allowed) {
  const usage = () => { console.error("Set RAB_API_URL and RAB_ADMIN_TOKEN. Usage: " + text); process.exit(2); };
  const positional = [], options = {}, args = process.argv.slice(2);
  while (args.length) {
    const a = args.shift();
    if (!a.startsWith("--")) { positional.push(a); continue; }
    const kind = allowed[a.slice(2)], v = args.shift()?.trim();
    if (!kind || v === undefined || a.slice(2) in options) usage();
    if (kind === "minor" ? !MINOR.test(v) : kind === "uuid" ? !UUID.test(v) : v.length < 5 || v.length > 2000) usage();
    options[a.slice(2)] = kind === "minor" ? Number(v) : v;
  }
  return { positional, options, usage, ask: (path, body) => ask(path, body, usage) };
}

const { RAB_API_URL, RAB_ADMIN_TOKEN } = process.env;
async function ask(path, body, usage) {
  let url;
  try { url = new URL(RAB_API_URL); } catch { usage(); }
  if (!RAB_ADMIN_TOKEN?.trim() || url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) usage();
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(120_000),
      headers: { Authorization: "Bearer " + RAB_ADMIN_TOKEN, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json().catch(() => null);
    if (response.ok && result) return result;
    // The figures a refusal names are what the next command needs: the fee to accept, or the debt as it is now.
    const figures = Object.entries(result ?? {}).filter(([k, v]) => k.endsWith("Minor") && Number.isSafeInteger(v)).map(([k, v]) => " " + k + "=" + v).join("");
    console.error("Not done (HTTP " + response.status + (result?.error ? ", " + result.error : "") + "). " + (result?.message ?? "Run it again to find out.") + figures);
  } catch {
    console.error("No confirmation. Run this again to find out: what was already recorded is not recorded twice.");
  }
  process.exit(1);
}
