// Both installation profiles use the live Render API and the separate public website.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploymentConsistencyProblem } from '../../lib/deploymentConsistency.ts';

const __dir = dirname(fileURLToPath(import.meta.url));
const eas = JSON.parse(readFileSync(pathResolve(__dir, '../../../eas.json'), 'utf8')) as {
  build: Record<string, { distribution?: string; environment?: string; env?: Record<string, string>; [k: string]: unknown }>;
};
const PUBLISHED = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://ajrurzioarfkagpuxfnb.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_xp3JiB50mBYHn1S_XjzOAg_rIoEqZKS',
  EXPO_PUBLIC_API_BASE_URL: 'https://rumazi-production-api.onrender.com',
};

describe('eas.json production-backed profiles', () => {
  it('no profile carries an empty env value (eas.json rejects it, and then every eas command fails)', () => {
    for (const [name, profile] of Object.entries(eas.build)) {
      for (const [k, v] of Object.entries(profile.env ?? {})) {
        assert.ok(typeof v === 'string' && v.length > 0, `build.${name}.env.${k} is empty`);
      }
    }
  });

  for (const name of ['production', 'preview'] as const) {
    describe(name, () => {
      const p = eas.build[name];

      it("inlines the published app's Supabase URL, publishable key and API base", () => {
        assert.ok(p, `build.${name} is missing`);
        assert.equal(p.env?.EXPO_PUBLIC_SUPABASE_URL, PUBLISHED.EXPO_PUBLIC_SUPABASE_URL);
        assert.equal(p.env?.EXPO_PUBLIC_SUPABASE_ANON_KEY, PUBLISHED.EXPO_PUBLIC_SUPABASE_ANON_KEY);
        assert.equal(p.env?.EXPO_PUBLIC_API_BASE_URL, PUBLISHED.EXPO_PUBLIC_API_BASE_URL);
        assert.equal(p.env?.EXPO_PUBLIC_WEB_ORIGIN, 'https://rumazi.com');
      });

      it('names production and nothing else: no beta value, no deployment label, no secret', () => {
        const text = JSON.stringify(p);
        assert.ok(!text.includes('emfpckykpzfturllshly') && !text.includes('portava-beta'), `build.${name} names beta`);
        assert.ok(!text.includes('portava.replit.app'), `build.${name} names the retired origin`);
        // Unlabelled, like the published bundle: a 'production' label demands every address be a KNOWN production host.
        assert.equal(p.env?.EXPO_PUBLIC_DEPLOYMENT_ENV, undefined);
        assert.match(p.env?.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '', /^sb_publishable_[A-Za-z0-9_-]+$/);
        assert.ok(!/eyJ[A-Za-z0-9_-]{10,}|sb_secret_|service_role/.test(text), 'no JWT anon key, secret key or service-role key');
      });

      it("passes the app's own deployment gate (src/lib/deploymentConsistency.ts)", () => {
        assert.equal(deploymentConsistencyProblem({
          supabaseUrl: p.env?.EXPO_PUBLIC_SUPABASE_URL,
          apiBaseUrl: p.env?.EXPO_PUBLIC_API_BASE_URL,
          webOrigin: p.env?.EXPO_PUBLIC_WEB_ORIGIN,
          deploymentEnv: p.env?.EXPO_PUBLIC_DEPLOYMENT_ENV,
          publishableKey: p.env?.EXPO_PUBLIC_SUPABASE_ANON_KEY,
        }), null);
      });
    });
  }

  it('production is a store build (TestFlight / Play) that reads the production EAS environment; preview stays internal', () => {
    assert.equal(eas.build.production.distribution ?? 'store', 'store');
    assert.equal(eas.build.production.environment, 'production');
    assert.equal(eas.build.production.autoIncrement, true);
    assert.equal(eas.build.preview.distribution, 'internal');
  });

  it('development never reaches production: it is staging as a whole, and passes the gate', () => {
    const env = eas.build.development.env ?? {};
    for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_BASE_URL', 'EXPO_PUBLIC_WEB_ORIGIN']) {
      assert.equal(env[name], eas.build.beta.env?.[name], name);
    }
    assert.equal(deploymentConsistencyProblem({
      supabaseUrl: env.EXPO_PUBLIC_SUPABASE_URL, apiBaseUrl: env.EXPO_PUBLIC_API_BASE_URL,
      webOrigin: env.EXPO_PUBLIC_WEB_ORIGIN, publishableKey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    }), null);
  });

  it('build numbers are counted by EAS, not by whichever checkout ran the build', () => {
    // With the default (local) source, autoIncrement rewrites app.json in the building checkout only: a build from Replit
    // and one from a laptop would both upload buildNumber 3, and App Store Connect refuses the second.
    assert.equal((eas as unknown as { cli?: { appVersionSource?: string } }).cli?.appVersionSource, 'remote');
  });
});
