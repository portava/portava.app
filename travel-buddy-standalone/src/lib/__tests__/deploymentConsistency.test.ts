/**
 * deploymentConsistency — a build whose database and API belong to different
 * deployments must not run (verifier F4b). Pure rule, plus the shape of its one
 * call site: app/_layout.tsx must read the four addresses as literal
 * `process.env.EXPO_PUBLIC_*` (Expo inlines only those) and wrap the whole app in
 * the gate.
 *
 * Run: node --import tsx/esm --test src/lib/__tests__/deploymentConsistency.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BETA_SENTRY_DSNS, KNOWN_DEPLOYMENTS, deploymentConsistencyProblem as problem, sentryDsnFor } from '../deploymentConsistency.ts';

const __dir = dirname(fileURLToPath(import.meta.url));

const PROD_DB = 'https://ajrurzioarfkagpuxfnb.supabase.co';
const BETA_DB = 'https://emfpckykpzfturllshly.supabase.co';
const PROD_API = 'https://portava.replit.app';
const PROD_DOMAIN = 'https://rumazi.com';
const BETA_API = 'https://portava-beta.replit.app';

describe('deploymentConsistencyProblem', () => {
  it('ships preview and production with the API and website on separate origins', () => {
    const { build } = JSON.parse(readFileSync(pathResolve(__dir, '../../../eas.json'), 'utf8'));
    const replit = readFileSync(pathResolve(__dir, '../../../../.replit'), 'utf8');
    assert.equal(/EXPO_PUBLIC_API_BASE_URL\s*=\s*"([^"]+)"/.exec(replit)?.[1], build.production.env.EXPO_PUBLIC_API_BASE_URL);
    assert.equal(/EXPO_PUBLIC_WEB_ORIGIN\s*=\s*"([^"]+)"/.exec(replit)?.[1], PROD_DOMAIN);
    for (const profile of ['preview', 'production']) {
      const env = build[profile].env;
      assert.equal(env.EXPO_PUBLIC_API_BASE_URL, 'https://rumazi-production-api.onrender.com');
      assert.equal(env.EXPO_PUBLIC_WEB_ORIGIN, PROD_DOMAIN);
      assert.equal(env.EXPO_PUBLIC_SUPABASE_URL, PROD_DB);
    }
  });

  it('accepts the Render staging host only with the beta project', () => {
    const origin = 'https://rumazi-staging.onrender.com';
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: origin, webOrigin: origin, deploymentEnv: 'beta' }), null);
    assert.ok(problem({ supabaseUrl: PROD_DB, apiBaseUrl: origin }));
  });

  it('recognizes the Render API as production even with a separate web domain', () => {
    const apiBaseUrl = 'https://rumazi-production-api.onrender.com';
    assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl, webOrigin: PROD_DOMAIN }), null);
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl, webOrigin: BETA_API }));
  });

  it('production build, production addresses: runs (production unchanged)', () => {
    assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: PROD_API, webOrigin: PROD_API }), null);
  });

  it('production API with the public domain as its web origin: runs', () => {
    const api = 'https://rumazi-production-api.onrender.com';
    for (const webOrigin of [PROD_DOMAIN, 'https://RUMAZI.com/', 'https://www.rumazi.com', api]) {
      assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: api, webOrigin }), null);
      assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: api, webOrigin, deploymentEnv: 'production' }), null);
    }
  });

  it('REFUSED: the public website as the API, whatever the rest names (it has none since December 2026)', () => {
    for (const apiBaseUrl of [PROD_DOMAIN, 'https://www.rumazi.com', 'https://RUMAZI.com./api']) {
      for (const supabaseUrl of [PROD_DB, BETA_DB, undefined]) {
        for (const deploymentEnv of [undefined, 'production', 'beta']) {
          assert.ok(problem({ supabaseUrl, apiBaseUrl, webOrigin: PROD_DOMAIN, deploymentEnv }), `${apiBaseUrl} ${supabaseUrl} ${deploymentEnv}`);
        }
      }
    }
  });

  it('REFUSED: the www name as the web origin of a beta build', () => {
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: 'https://www.rumazi.com' }));
  });

  it('REFUSED: beta database with the public production domain as its API or web origin', () => {
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: PROD_DOMAIN })), /API address \(rumazi\.com\) is the public website/);
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: PROD_DOMAIN }));
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: PROD_DOMAIN, deploymentEnv: 'beta' })), /its API \(rumazi\.com\)/);
    // a host that merely ends in the domain's letters is not it
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: 'https://notrumazi.com' }), null);
  });

  it('beta build, beta addresses: runs', () => {
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: BETA_API, deploymentEnv: 'beta' }), null);
  });

  it('development and test addresses are not judged', () => {
    assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: 'http://localhost:8080' }), null);
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: 'https://abc.kirk.replit.dev' }), null);
    assert.equal(problem({}), null);
  });

  it('REFUSED: beta database with production API (the half-overridden beta build)', () => {
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: PROD_API })), /database is beta but its API is production/);
  });

  it('REFUSED: production database with beta API (the reverse)', () => {
    assert.match(String(problem({ supabaseUrl: PROD_DB, apiBaseUrl: BETA_API })), /database is production but its API is beta/);
  });

  it('REFUSED: database and API agree but the web origin is the other deployment', () => {
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: PROD_API }));
  });

  it('REFUSED: a beta-declared build fully overridden to production (agreement is not enough)', () => {
    const r = problem({ supabaseUrl: PROD_DB, apiBaseUrl: PROD_API, webOrigin: PROD_API, deploymentEnv: 'beta' });
    assert.match(String(r), /This is a beta build, but its database .* and its API .* are not beta's/);
  });

  it('REFUSED: a beta-declared build with only its API on production, case-insensitive host', () => {
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl: 'https://PORTAVA.replit.app', deploymentEnv: 'beta' }));
  });

  it('REFUSED (verifier N7): an http:// or path-suffixed Supabase URL is judged by its host', () => {
    assert.ok(problem({ supabaseUrl: 'http://ajrurzioarfkagpuxfnb.supabase.co', apiBaseUrl: BETA_API }));
    assert.ok(problem({ supabaseUrl: `${PROD_DB}/rest/v1`, apiBaseUrl: BETA_API }));
    assert.ok(problem({ supabaseUrl: 'https://AJRURZIOARFKAGPUXFNB.supabase.co:443/', apiBaseUrl: BETA_API }));
    assert.ok(problem({ supabaseUrl: `${PROD_DB}/rest/v1`, apiBaseUrl: BETA_API, webOrigin: BETA_API, deploymentEnv: 'beta' }));
    // the same spellings of the RIGHT project still run
    assert.equal(problem({ supabaseUrl: `${BETA_DB}/rest/v1`, apiBaseUrl: BETA_API, webOrigin: BETA_API, deploymentEnv: 'beta' }), null);
    assert.equal(problem({ supabaseUrl: 'http://ajrurzioarfkagpuxfnb.supabase.co/', apiBaseUrl: PROD_API }), null);
  });

  it('REFUSED (N7 residual): a trailing-dot host is judged, unlabelled and beta-labelled', () => {
    // unlabelled: production database (FQDN spelling) + beta API, and beta database + production API (FQDN)
    assert.ok(problem({ supabaseUrl: 'https://ajrurzioarfkagpuxfnb.supabase.co.', apiBaseUrl: BETA_API }));
    assert.ok(problem({ supabaseUrl: BETA_DB, apiBaseUrl: 'https://portava.replit.app./' }));
    // beta-labelled: the same two
    assert.match(String(problem({ supabaseUrl: 'https://ajrurzioarfkagpuxfnb.supabase.co.', apiBaseUrl: BETA_API, deploymentEnv: 'beta' })), /its database \(ajrurzioarfkagpuxfnb\)/);
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: 'https://portava.replit.app./', deploymentEnv: 'beta' })), /its API \(portava\.replit\.app\)/);
    // and the right project spelled that way still runs
    assert.equal(problem({ supabaseUrl: 'https://emfpckykpzfturllshly.supabase.co.', apiBaseUrl: 'https://portava-beta.replit.app./', deploymentEnv: 'beta' }), null);
  });

  it('REFUSED: an unknown declared deployment', () => {
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, deploymentEnv: 'staging' })), /unknown deployment/);
  });

  it('the error sentence carries no key: only refs and hosts', () => {
    const r = String(problem({ supabaseUrl: PROD_DB, apiBaseUrl: BETA_API, deploymentEnv: 'beta' }));
    assert.doesNotMatch(r, /sb_publishable_|eyJ/);
  });
});

describe('the publishable key agrees with the deployment (lane BETA2, 2026-10-07)', () => {
  const PROD_KEY = KNOWN_DEPLOYMENTS.find((d) => d.name === 'production')!.publishableKey;
  const BETA_KEY = KNOWN_DEPLOYMENTS.find((d) => d.name === 'beta')!.publishableKey;

  it("the known keys are exactly .replit's (production) and eas.json beta profile's (beta)", () => {
    const replit = readFileSync(pathResolve(__dir, '../../../../.replit'), 'utf8');
    assert.equal(PROD_KEY, /EXPO_PUBLIC_SUPABASE_ANON_KEY\s*=\s*"([^"]+)"/.exec(replit)?.[1]);
    const eas = JSON.parse(readFileSync(pathResolve(__dir, '../../../eas.json'), 'utf8')) as { build: Record<string, { env?: Record<string, string> }> };
    assert.equal(BETA_KEY, eas.build.beta.env?.EXPO_PUBLIC_SUPABASE_ANON_KEY);
  });

  it('matching key: runs (production and beta)', () => {
    assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: PROD_API, webOrigin: PROD_API, publishableKey: PROD_KEY }), null);
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: BETA_API, deploymentEnv: 'beta', publishableKey: BETA_KEY }), null);
  });

  it('REFUSED: a beta build that carries production\'s key (the preview environment won the key, the profile won the URL)', () => {
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, webOrigin: BETA_API, deploymentEnv: 'beta', publishableKey: PROD_KEY })), /its publishable key \(production's\)/);
    assert.match(String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, publishableKey: PROD_KEY })), /publishable key is production's/);
  });

  it("REFUSED: a production build that carries beta's key", () => {
    assert.ok(problem({ supabaseUrl: PROD_DB, apiBaseUrl: PROD_API, publishableKey: BETA_KEY }));
  });

  it('an unknown (rotated) key or an absent key is not judged, so a rotation never bricks a build', () => {
    assert.equal(problem({ supabaseUrl: PROD_DB, apiBaseUrl: PROD_API, publishableKey: 'sb_publishable_rotated' }), null);
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, deploymentEnv: 'beta', publishableKey: 'sb_publishable_rotated' }), null);
    assert.equal(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, deploymentEnv: 'beta' }), null);
  });

  it('the sentence names the deployment, never the key', () => {
    const r = String(problem({ supabaseUrl: BETA_DB, apiBaseUrl: BETA_API, deploymentEnv: 'beta', publishableKey: PROD_KEY }));
    assert.doesNotMatch(r, /sb_publishable_/);
  });
});

describe('Sentry: a beta build reports only to an allowlisted beta DSN (lead, 2026-10-07)', () => {
  const DSN = 'https://0123456789abcdef0123456789abcdef@o4500000000000000.ingest.us.sentry.io/4500000000000001';

  it('unlabelled and production builds keep their DSN (unchanged)', () => {
    assert.equal(sentryDsnFor(undefined, DSN), DSN);
    assert.equal(sentryDsnFor('', DSN), DSN);
    assert.equal(sentryDsnFor('production', DSN), DSN);
    assert.equal(sentryDsnFor(undefined, undefined), undefined);
  });

  it('refuses placeholders and malformed DSNs before native startup in every environment', () => {
    for (const env of [undefined, '', 'production', 'beta']) {
      for (const invalid of [undefined, '', 'none', 'undefined', 'https://sentry.io/123', 'file://key@host/1', 'https://key@host/project']) {
        assert.equal(sentryDsnFor(env, invalid), undefined);
      }
    }
    assert.equal(sentryDsnFor('production', ` ${DSN} `), DSN);
  });

  it("REFUSED: a beta build with any DSN not on the allowlist (production's included) initialises Sentry with none", () => {
    assert.equal(sentryDsnFor('beta', DSN), undefined);
    assert.equal(sentryDsnFor('staging', DSN), undefined);
    assert.deepEqual(BETA_SENTRY_DSNS, [], 'empty until the owner creates the beta Sentry project');
  });

  it("app/_layout.tsx initialises Sentry through the rule, with the literal inlined reads", () => {
    const layout = readFileSync(pathResolve(__dir, '../../../app/_layout.tsx'), 'utf8');
    const init = layout.slice(layout.indexOf('Sentry.init({'), layout.indexOf('Sentry.init({') + 300);
    assert.match(init, /dsn: sentryDsnFor\(process\.env\.EXPO_PUBLIC_DEPLOYMENT_ENV, process\.env\.EXPO_PUBLIC_SENTRY_DSN\),/);
    assert.equal((layout.match(/Sentry\.init\(/g) ?? []).length, 1, 'one init, and it goes through the rule');
    assert.match(layout, /if \(startupSentryDsn\) Sentry\.init\(/, 'invalid DSNs never initialize the native SDK');
  });
});

describe('app/_layout.tsx wires the gate around the whole app', () => {
  const layout = readFileSync(pathResolve(__dir, '../../../app/_layout.tsx'), 'utf8');

  it('reads the four addresses and the publishable key as literal process.env.EXPO_PUBLIC_* (inlined by Expo)', () => {
    for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_WEB_ORIGIN', 'EXPO_PUBLIC_DEPLOYMENT_ENV']) {
      assert.ok(layout.includes(`process.env.${name}`), name);
    }
  });

  it('passes the inlined publishable key to the rule (lane BETA2)', () => {
    const call = layout.slice(layout.indexOf('const DEPLOYMENT_PROBLEM = deploymentConsistencyProblem({'));
    assert.match(call.slice(0, call.indexOf('});')), /publishableKey: process\.env\.EXPO_PUBLIC_SUPABASE_ANON_KEY,/);
  });

  it('the default export renders the app only inside DeploymentGate with the computed problem', () => {
    const tail = layout.slice(layout.indexOf('export default function RootLayout()'));
    assert.match(tail, /<DeploymentGate problem=\{DEPLOYMENT_PROBLEM\}>\s*<RootLayoutApp \/>\s*<\/DeploymentGate>/);
    assert.equal((layout.match(/export default function/g) ?? []).length, 1);
  });
});

it("the web bundle that .replit publishes runs, and calls the API the installed app calls", () => {
  const replit = readFileSync(pathResolve(__dir, '../../../../.replit'), 'utf8');
  const value = (name: string) => new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, 'm').exec(replit)?.[1];
  const production = JSON.parse(readFileSync(pathResolve(__dir, '../../../eas.json'), 'utf8')).build.production.env;
  assert.equal(value('EXPO_PUBLIC_API_BASE_URL'), production.EXPO_PUBLIC_API_BASE_URL);
  assert.equal(problem({ supabaseUrl: value('EXPO_PUBLIC_SUPABASE_URL'), apiBaseUrl: value('EXPO_PUBLIC_API_BASE_URL'), webOrigin: value('EXPO_PUBLIC_WEB_ORIGIN'), publishableKey: value('EXPO_PUBLIC_SUPABASE_ANON_KEY') }), null);
});

it('ships both API and share links on the matching Render service, never the marketing site', () => {
  const builds = JSON.parse(readFileSync(pathResolve(__dir, '../../../eas.json'), 'utf8')).build;
  for (const profile of ['preview', 'production', 'beta', 'beta-store']) {
    const { env } = builds[profile];
    const beta = profile.startsWith('beta');
    const base = beta ? 'https://rumazi-staging.onrender.com' : 'https://rumazi-production-api.onrender.com';
    assert.equal(env.EXPO_PUBLIC_API_BASE_URL, base);
    const web = beta ? base : 'https://rumazi.com'; // links carry the public domain, a beta's its own server
    assert.equal(env.EXPO_PUBLIC_WEB_ORIGIN, web);
    const addresses = { supabaseUrl: env.EXPO_PUBLIC_SUPABASE_URL, apiBaseUrl: base, webOrigin: web, deploymentEnv: beta ? 'beta' : 'production' };
    assert.equal(problem(addresses), null);
    assert.ok(problem({...addresses, supabaseUrl: beta ? PROD_DB : BETA_DB}));
  }
});
