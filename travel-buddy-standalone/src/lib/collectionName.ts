import { tr } from '../i18n/index.ts';

/** What a collection is called on screen. The one the server makes for everybody is stored under its English name. */
export function collectionName(collection: { name: string; isDefault?: boolean }): string {
  return collection.isDefault && collection.name === 'Saved' ? tr('posts.saved') : collection.name;
}
