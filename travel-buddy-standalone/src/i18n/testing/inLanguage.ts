/**
 * Component tests in another language. A run of the app has one language, set before any screen module loads, so the
 * screen under test is loaded anew after setting it. Several languages in one file: name the screen as second argument;
 * it is loaded before the tests of each `describe`, and `app()` gives it together with the test library.
 *
 *   describe.each(['vi', 'ar'] as const)('trip card in %s', (locale) => {
 *     const app = inLanguage(locale, () => require('../TripCard.tsx') as typeof import('../TripCard.tsx'));
 *     it('shows no English', async () => {
 *       const { TripCard, render, englishOnScreen } = app();
 *       await render(<TripCard … />);
 *       expect(englishOnScreen('trips')).toEqual([]);
 *
 * One language in the whole file: `const { render, screen } = inLanguage('ar')`, then `require` the screen.
 * Import only types of the app at the top: a normal import would load it in English. Other modules that a test needs
 * from the same run (react-native's Alert, a service it spies on) are required inside the test or added in the function.
 */
import { afterEach, beforeAll, jest } from '@jest/globals'; import type * as Rntl from '@testing-library/react-native';
import type { Catalog, PluralEntry } from '../core.ts';
import type { AppLocale } from '../locales.ts';

type Json = { props?: Record<string, unknown>; children?: unknown } | string | null | undefined | Json[];

/** Everything a person can see or hear: whole lines as they stand in one element, and labels. */
function shownAndSpoken(node: Json, into: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((one) => shownAndSpoken(one, into));
  else if (node && typeof node === 'object') {
    for (const name of ['accessibilityLabel', 'accessibilityHint', 'aria-label', 'placeholder', 'title']) {
      const value = node.props?.[name];
      if (typeof value === 'string') into.push(value);
    }
    const children = (Array.isArray(node.children) ? node.children : [node.children]) as Json[];
    const line = children.filter((child) => typeof child === 'string').join('');
    if (line) into.push(line);
    children.forEach((child) => shownAndSpoken(typeof child === 'string' ? null : child, into));
  }
  return into;
}

const forms = (entry: string | PluralEntry | undefined): string[] => (entry === undefined ? [] : typeof entry === 'string' ? [entry] : Object.values(entry));
const asPattern = (text: string) => new RegExp(`^${text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*?')}$`);

type Drawing = typeof Rntl & { englishOnScreen: (...namespaces: string[]) => string[] };

function start(locale: AppLocale, library: () => typeof Rntl): Drawing {
  jest.resetModules();
  const { setActiveLocale } = require('../core.ts') as typeof import('../core.ts');
  const { en } = require('../catalogs/en/index.ts') as { en: Catalog };
  const catalog = (locale === 'vi' ? require('../catalogs/vi/index.ts').vi : locale === 'ar' ? require('../catalogs/ar/index.ts').ar : {}) as Catalog;
  setActiveLocale(locale, catalog);
  const rntl = library();

  /** The English texts of these language files that are on the screen although the language has its own words. */
  const englishOnScreen = (...namespaces: string[]): string[] => {
    const english = ['common', ...namespaces].flatMap((ns) => {
      if (!en[ns]) throw new Error(`There is no language file "${ns}"`);
      return Object.entries(en[ns]).flatMap(([key, entry]) => {
        const own = forms(catalog[ns]?.[key]);
        return forms(entry).filter((text) => !own.includes(text) && /\p{L}{2}/u.test(text.replace(/\{\w+\}/g, ''))).map(asPattern);
      });
    });
    const shown = shownAndSpoken(rntl.screen.toJSON() as Json);
    if (shown.length === 0) throw new Error('Nothing is on the screen, so nothing was checked');
    return [...new Set(shown.filter((text) => english.some((pattern) => pattern.test(text))))];
  };
  // The library replaces its `screen` at every render; this one stays valid when it is taken apart above.
  const screen = new Proxy({} as typeof rntl.screen, { get: (_, name) => rntl.screen[name as keyof typeof rntl.screen] });
  return { ...rntl, screen, englishOnScreen };
}

export function inLanguage(locale: AppLocale): Drawing;
export function inLanguage<Screen extends object>(locale: AppLocale, load: () => Screen): () => Drawing & Screen;
export function inLanguage(locale: AppLocale, load?: () => object): unknown {
  if (!load) return start(locale, () => require('@testing-library/react-native') as typeof Rntl);
  let app: (Drawing & object) | null = null;
  // Many modules load only when they are first used. Loading inside the hook keeps them all in the run of this describe.
  beforeAll(() => {
    // The plain entry adds hooks of its own, which is too late here; "pure" leaves the cleaning up to us.
    const drawing = start(locale, () => require('@testing-library/react-native/pure') as typeof Rntl);
    app = { ...load(), ...drawing };
  });
  afterEach(async () => { await app?.cleanup(); });
  return () => {
    if (!app) throw new Error('The screen is loaded before the tests of this describe: call app() inside a test');
    return app;
  };
}
