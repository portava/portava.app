import type { Catalog } from './core.ts';
import type { AppLocale } from './locales.ts';

/**
 * The texts of one language, evaluated only when they are asked for: a start loads the active language and no other.
 * Every path is written out because Metro bundles only what it can read. A language that cannot be loaded gives
 * null, which shows English.
 */
export function loadCatalog(locale: AppLocale): Catalog | null {
  try {
    switch (locale) {
      case 'en': return null; // part of core.ts
      case 'vi': return (require('./catalogs/vi/index.ts') as typeof import('./catalogs/vi/index.ts')).vi;
      case 'ar': return (require('./catalogs/ar/index.ts') as typeof import('./catalogs/ar/index.ts')).ar;
      case 'ko': return (require('./catalogs/ko/index.ts') as typeof import('./catalogs/ko/index.ts')).ko;
      case 'zh': return (require('./catalogs/zh/index.ts') as typeof import('./catalogs/zh/index.ts')).zh;
    }
  } catch {
    return null;
  }
}
