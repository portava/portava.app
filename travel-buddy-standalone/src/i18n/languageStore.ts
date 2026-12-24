/**
 * The chosen language, kept where a start can read it before anything is drawn: a small file on the phone,
 * localStorage in a browser. AsyncStorage would answer after the first screen.
 */
import { Platform } from 'react-native';
import { parseStored, type StoredLanguage } from './startPlan.ts';

const NAME = 'portava-language.json';

interface Slot { read(): string | null; write(text: string): void; clear(): void }

function slot(): Slot {
  if (Platform.OS === 'web') {
    const storage = window.localStorage;
    return { read: () => storage.getItem(NAME), write: (text) => storage.setItem(NAME, text), clear: () => storage.removeItem(NAME) };
  }
  // Loaded here, so that a build without the native module cannot stop a start.
  const { File, Paths } = require('expo-file-system') as typeof import('expo-file-system');
  const file = new File(Paths.document, NAME);
  return { read: () => (file.exists ? file.textSync() : null), write: (text) => file.write(text), clear: () => file.delete() };
}

/** null: it could not be read, for example before a locked phone was opened for the first time. */
export function readStoredLanguage(): StoredLanguage | null {
  try { return parseStored(slot().read()); } catch { return null; }
}

/** False when it was not kept. What was stored before then stays, as far as the phone allows. */
export function storeLanguage(next: StoredLanguage): boolean {
  const text = JSON.stringify(next);
  let before: string | null = null;
  let kept: Slot;
  try {
    kept = slot();
    before = kept.read();
  } catch { return false; }
  try {
    kept.write(text);
    if (kept.read() === text) return true;
  } catch { /* a full phone can leave half of it: put back what was there */ }
  try { if (before === null) kept.clear(); else kept.write(before); } catch { /* nothing more can be done */ }
  return false;
}
