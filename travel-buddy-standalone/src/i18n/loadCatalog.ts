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
      case 'es': return (require('./catalogs/es/index.ts') as typeof import('./catalogs/es/index.ts')).es;
      case 'pt': return (require('./catalogs/pt/index.ts') as typeof import('./catalogs/pt/index.ts')).pt;
      case 'fr': return (require('./catalogs/fr/index.ts') as typeof import('./catalogs/fr/index.ts')).fr;
      case 'ja': return (require('./catalogs/ja/index.ts') as typeof import('./catalogs/ja/index.ts')).ja;
      case 'th': return (require('./catalogs/th/index.ts') as typeof import('./catalogs/th/index.ts')).th;
    }
  } catch {
    return null;
  }
}
