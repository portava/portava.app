/** Headless WebKit smoke test. Only the outgoing OS launch is simulated. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { webkit } = createRequire(import.meta.url)('playwright-core');
const overlay = fileURLToPath(new URL('../../../public-tour/', import.meta.url));
const assets = resolve(process.argv[2] || overlay);
assert.ok(existsSync(join(assets, 'styles.css')), 'Pass the directory of the pinned tour assets');
const browser = await webkit.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'https://tour.invalid' || request.method() !== 'GET') return route.abort();
    const name = request.isNavigationRequest() ? 'index.html' : url.pathname.slice(1);
    if (name === 'open-rumazi.js') {
      const code = readFileSync(join(overlay, name), 'utf8');
      const launch = 'location.assign(target)';
      assert.ok(code.includes(launch));
      return route.fulfill({ contentType: 'application/javascript', body: code.replace(launch,
        '(window.attempts ??= []).push(target); throw Error("Cancelled by user")') });
    }
    if (name === 'index.html') return route.fulfill({ path: join(overlay, name) });
    const file = resolve(assets, name);
    if (!file.startsWith(assets + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ path: file });
  });

  const button = page.locator('[data-open-rumazi]');
  const form = page.locator('.hero__form [data-waitlist]');
  const dest = 'travelbuddy:///invite/test-token';
  await page.goto('https://tour.invalid/invite/test-token?from=share#open-rumazi');
  assert.equal(page.url(), 'https://tour.invalid/invite/test-token?from=share');
  assert.deepEqual(await page.evaluate(() => window.attempts), [dest]);
  assert.equal(await button.getAttribute('href'), dest);
  assert.ok(await button.isVisible(), 'manual launch link stays available');
  assert.ok(await form.isVisible(), 'waitlist stays available');
  await page.reload();
  assert.equal(await page.evaluate(() => window.attempts), undefined);
  assert.equal(await button.getAttribute('href'), dest);
  await page.goto('https://tour.invalid/auth/callback#open-rumazi');
  assert.ok(await button.isHidden());
  assert.equal(await page.evaluate(() => window.attempts), undefined);
  assert.deepEqual(errors, []);
  console.log('WebKit passed: one attempted handoff, manual retry and waitlist visible, no reload launch, private route refused');
} finally {
  await browser.close();
}
