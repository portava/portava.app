import { useEffect, useState } from 'react';
import { appointmentCriteria } from '../services/rentABuddy.ts'; import { codeLabel, codeText, tr } from '../i18n/index.ts';

/**
 * What an appointment asks a Buddy for ("Fluent English", "Has a car") is kept as a code. The server names the codes;
 * until it has answered, the code itself is said in words. A transport wish is asked for or not, everything else has a
 * level from 1 to 5.
 */
export function useCriterionNames(): { name: (code: string) => string; wish: (code: string, level: number) => string } {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const r = await appointmentCriteria();
      if (mounted && r.ok) setNames(Object.fromEntries(r.data.criteria.map((c) => [c.key, c.label])));
    })().catch(() => {});
    return () => { mounted = false; };
  }, []);
  const name = (code: string) => {
    const words = code.slice(code.indexOf(':') + 1).trim(); // the server's name for it is English: both are looked up
    return names[code] ? codeText(names[code]) : codeLabel(words);
  };
  return { name, wish: (code, level) => code.startsWith('transport:') ? name(code) : tr('buddyBooking.criterionLevel', { name: name(code), level }) };
}
