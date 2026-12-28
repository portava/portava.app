/**
 * deploymentConsistency — a build whose database and API belong to different
 * deployments must not run.
 *
 * The app inlines three public addresses at build time (EXPO_PUBLIC_SUPABASE_URL,
 * EXPO_PUBLIC_API_BASE_URL, EXPO_PUBLIC_WEB_ORIGIN) and the Supabase PUBLISHABLE
 * key (EXPO_PUBLIC_SUPABASE_ANON_KEY). They come from eas.json's
 * build profile and from the EAS environment the profile reads, and Expo does
 * not document which wins for a plain `eas build` (docs/eas-runbook.md
 * § "Private beta build"). A half-overridden build — beta's database with
 * production's API, or the reverse — would send a person's session to one
 * deployment and their data requests to the other. This rule catches that
 * whichever side wins, and the root layout (app/_layout.tsx, at its foot)
 * shows a clear error screen instead of the app.
 *
 *   - Each address is mapped to a KNOWN deployment when it names one
 *     (production: Supabase ref ajrurzioarfkagpuxfnb; beta: ref
 *     emfpckykpzfturllshly; their hosts are listed below).
 *     Addresses that name none (a dev server, localhost, a test origin) are not judged.
 *     The publishable key is mapped the same way (production's is the one
 *     .replit commits, beta's the one eas.json's `beta` profile carries; both are
 *     public by design). An unknown key — a rotated one — is not judged, so a
 *     key rotation never bricks a build; a known key of the OTHER deployment is
 *     a half-overridden build whose every request would be refused (401).
 *   - Two known deployments among the four → refused.
 *   - The public website (rumazi.com) as the API → refused: it is production's
 *     web origin, but it answers no /api request.
 *   - EXPO_PUBLIC_DEPLOYMENT_ENV (set only by the `beta` profile in eas.json, so
 *     no EAS environment can supply it) demands that every address name that
 *     deployment: a beta build fully overridden to production is refused too.
 *
 * Pure: the caller passes the inlined values (Expo inlines only literal
 * `process.env.EXPO_PUBLIC_*` reads, so the reads stay at the call site).
 */

export interface KnownDeployment {
  name: 'production' | 'beta';
  supabaseRef: string;
  /** Every host the deployment's API answers on; each may be its web origin too. */
  apiHosts: readonly string[];
  /** Hosts that are only its public website. */
  webHosts: readonly string[];
  /** The project's PUBLISHABLE key (public by design). src/lib/__tests__/deploymentConsistency.test.ts pins both to their sources. */
  publishableKey: string;
}

export const KNOWN_DEPLOYMENTS: readonly KnownDeployment[] = [
  { name: 'production', supabaseRef: 'ajrurzioarfkagpuxfnb', apiHosts: ['portava.replit.app', 'rumazi-production-api.onrender.com'], webHosts: ['rumazi.com', 'www.rumazi.com'], publishableKey: 'sb_publishable_xp3JiB50mBYHn1S_XjzOAg_rIoEqZKS' },
  { name: 'beta', supabaseRef: 'emfpckykpzfturllshly', apiHosts: ['portava-beta.replit.app', 'rumazi-staging.onrender.com'], webHosts: [], publishableKey: 'sb_publishable_7yEaIX8v9uM34PbbPOHM6Q_YeoIBLZC' },
];

export interface DeploymentAddresses {
  supabaseUrl?: string;
  apiBaseUrl?: string;
  webOrigin?: string;
  deploymentEnv?: string;
  publishableKey?: string;
}

/**
 * The project ref of any Supabase URL — `http://` or `https://`, with or without
 * a path, port or trailing slash (verifier N7): the host `<ref>.supabase.co`
 * decides, not the URL's exact spelling. Anything else → null (not judged).
 */
/** The known deployment a Supabase URL belongs to, by project ref; null when it is neither (not judged). */
export function knownDeploymentFor(supabaseUrl: string | undefined): KnownDeployment | null {
  const ref = supabaseRef(supabaseUrl);
  return ref ? KNOWN_DEPLOYMENTS.find((d) => d.supabaseRef === ref) ?? null : null;
}

function supabaseRef(url: string | undefined): string | null {
  const host = hostOf(url);
  const m = host ? /^([a-z0-9]+)\.supabase\.co$/.exec(host) : null;
  return m ? m[1] : null;
}

function hostOf(url: string | undefined): string | null {
  const v = (url ?? '').trim();
  if (!v) return null;
  try {
    // One trailing dot is the DNS-equivalent fully-qualified spelling
    // (`portava.replit.app.`); WHATWG URL keeps it, so strip it before judging.
    return new URL(v).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** null when the addresses are consistent; otherwise a sentence for the error screen (no secrets in it). */
export function deploymentConsistencyProblem(a: DeploymentAddresses): string | null {
  const ref = supabaseRef(a.supabaseUrl);
  const apiHost = hostOf(a.apiBaseUrl);
  const webHost = hostOf(a.webOrigin);
  const byRef = KNOWN_DEPLOYMENTS.find((d) => d.supabaseRef === ref)?.name ?? null;
  const byApi = apiHost === null ? null : KNOWN_DEPLOYMENTS.find((d) => d.apiHosts.includes(apiHost))?.name ?? null;
  const byWeb = webHost === null ? null : KNOWN_DEPLOYMENTS.find((d) => d.apiHosts.includes(webHost) || d.webHosts.includes(webHost))?.name ?? null;
  const key = (a.publishableKey ?? '').trim();
  const byKey = key ? KNOWN_DEPLOYMENTS.find((d) => d.publishableKey === key)?.name ?? null : null;

  const label = (a.deploymentEnv ?? '').trim();
  if (label) {
    const want = KNOWN_DEPLOYMENTS.find((d) => d.name === label);
    if (!want) return `This build declares an unknown deployment ("${label}").`;
    const wrong = [
      byRef !== want.name ? `its database (${ref ?? 'not a known project'})` : null,
      byApi !== want.name ? `its API (${apiHost ?? 'not set'})` : null,
      webHost !== null && byWeb !== want.name ? `its web origin (${webHost})` : null,
      byKey !== null && byKey !== want.name ? `its publishable key (${byKey}'s)` : null,
    ].filter(Boolean);
    return wrong.length ? `This is a ${want.name} build, but ${wrong.join(' and ')} ${wrong.length > 1 ? 'are' : 'is'} not ${want.name}'s.` : null;
  }

  if (apiHost !== null && KNOWN_DEPLOYMENTS.some((d) => d.webHosts.includes(apiHost))) {
    return `This build's API address (${apiHost}) is the public website, which has no API.`;
  }
  const names = new Set([byRef, byApi, byWeb, byKey].filter((n): n is KnownDeployment['name'] => n !== null));
  if (names.size > 1) {
    return `This build's database is ${byRef ?? 'unknown'} but its API is ${byApi ?? 'unknown'}${byWeb ? ` and its web origin is ${byWeb}` : ''}${byKey ? ` and its publishable key is ${byKey}'s` : ''}.`;
  }
  return null;
}

/**
 * Sentry DSNs a BETA build may report to (lead ruling, 2026-10-07). EMPTY until the owner creates the beta Sentry
 * project. Production's DSN lives in the EAS environment, not in this repo, and a beta build loads the `preview`
 * environment, so this is an ALLOWLIST: a beta build initialises Sentry only with a DSN listed here. Kept identical to
 * artifacts/api-server/src/lib/deploymentEnvironment.ts BETA_SENTRY_DSNS (scripts/src/beta-deployment-guard.test.ts).
 */
export const BETA_SENTRY_DSNS: readonly string[] = [];

/**
 * The DSN this build may initialise Sentry with. Unlabelled and production builds: the inlined DSN, unchanged. A
 * beta build: only an allowlisted beta DSN — production's (or any other) is refused, and Sentry stays a no-op. Any
 * other declared deployment: none (the deployment gate refuses to start it anyway).
 */
export function sentryDsnFor(deploymentEnv: string | undefined, dsn: string | undefined): string | undefined {
  const label = (deploymentEnv ?? '').trim();
  const value = (dsn ?? '').trim();
  if (!value) return undefined;
  // Native Sentry can crash while starting with a malformed DSN (including the
  // EAS "none" sentinel). Never pass configuration placeholders into native code.
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || !url.username || !/\/\d+$/.test(url.pathname)) return undefined;
  } catch { return undefined; }
  if (!label || label === 'production') return value;
  if (label === 'beta' && BETA_SENTRY_DSNS.includes(value)) return value;
  return undefined;
}
