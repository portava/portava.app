/**
 * Component tests in another language. A run of the app has one language, set before any screen module loads, so the
 * screen under test is loaded anew after setting it. Call this in the body of a `describe`, never inside a test:
 *
 *   describe.each(['vi', 'ar'] as const)('trip card in %s', (locale) => {
 *     const { render, screen, englishOnScreen } = inLanguage(locale);
 *     const { TripCard } = require('../TripCard.tsx') as typeof import('../TripCard.tsx');
 *     it('shows no English', async () => {
 *       await render(<TripCard … />);
 *       expect(englishOnScreen('trips')).toEqual([]);
 *
 * Import the screen's types only (`import type`): a normal import at the top would load it in English.
 */
import { jest } from '@jest/globals'; import type * as Rntl from '@testing-library/react-native';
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

export function inLanguage(locale: AppLocale): typeof Rntl & { englishOnScreen: (...namespaces: string[]) => string[] } {
  jest.resetModules();
  const { setActiveLocale } = require('../core.ts') as typeof import('../core.ts');
  const { en } = require('../catalogs/en/index.ts') as { en: Catalog };
  const catalog = (locale === 'vi' ? require('../catalogs/vi/index.ts').vi : locale === 'ar' ? require('../catalogs/ar/index.ts').ar : {}) as Catalog;
  setActiveLocale(locale, catalog);
  const rntl = require('@testing-library/react-native') as typeof Rntl;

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
