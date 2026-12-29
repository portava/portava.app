/**
 * The visibility that a form for a new memory starts with: the "Default memory
 * visibility" of the privacy page.
 *
 * Until the setting is read, and when it cannot be read, the form is private: a
 * failed read never shares more. The form names in `offered` what it can show for
 * each word of the setting; a word it does not offer is private as well. What the
 * person chose stays, also when the setting arrives later.
 */
import { useCallback, useEffect, useState } from 'react';
import { getPassportVisibilityPrefs, type MemoryVisibility } from '../services/passportStamps.ts';

export function useNewMemoryVisibility<T extends string>(open: boolean, offered: { private: T } & Partial<Record<MemoryVisibility, T>>) {
  const [saved, setSaved] = useState<string>('private');
  const [chosen, choose] = useState<T | null>(null);

  useEffect(() => {
    if (!open) return;
    let closed = false;
    const start = (word: string) => { if (!closed) setSaved(word); };
    (async () => getPassportVisibilityPrefs())()
      .then((read) => start(read.ok ? read.data.defaultMemoryVisibility : 'private'), () => start('private'));
    return () => { closed = true; setSaved('private'); choose(null); };
  }, [open]);

  const visibility = chosen ?? (Object.hasOwn(offered, saved) ? offered[saved as MemoryVisibility] : undefined) ?? offered.private;
  /** Before a save: a setting that arrives now no longer changes what is sent. */
  const keep = useCallback(() => choose(visibility), [visibility]);
  return { visibility, chosen, choose, keep };
}
