/**
 * The numbers in the safety notices of Rent a Buddy. 112, 911 and 999 reach nobody in many countries (Vietnam has 113 for
 * the police and 115 for an ambulance), so they come from the country essentials, as in EmergencyHelpSheet, where the
 * country of the booking is known. Without a country, without data for it or without an answer the notice names those three.
 */
import { useEffect, useState } from 'react';
import { getCountryEssentials } from '../../services/countryEssentials.ts';
import { tr } from '../../i18n/index.ts';
import { commaList } from '../../lib/inLine.ts';
import { inARow } from '../../lib/inARow.ts';
import { dialNumbersFor } from '../safeReturn/EmergencyHelpSheet.tsx';

export interface EmergencyNumbersText {
  numbers: string;
  /** What must stand beside the numbers of a country: that they can change. '' for the three of everywhere. */
  confirm: string;
}

const EVERYWHERE: EmergencyNumbersText = { numbers: '112 / 911 / 999', confirm: '' };

/** `country`: its code or its English name, as a Buddy and a place have it. */
export function useLocalEmergencyNumbers(country: string | null | undefined): EmergencyNumbersText {
  const [known, setKnown] = useState<(EmergencyNumbersText & { country: string }) | null>(null);
  useEffect(() => {
    if (!country) return undefined;
    let wanted = true;
    getCountryEssentials(country).then((essentials) => {
      const local = essentials ? dialNumbersFor(essentials) : [];
      if (!wanted || local.length === 0) return;
      setKnown({ country, numbers: commaList(local.map(({ number, reaches }) => tr('safety.reachesNumber', { reaches: inARow(reaches), number }))), confirm: essentials!.disclaimer });
    }).catch(() => { /* the three of everywhere stay */ });
    return () => { wanted = false; };
  }, [country]);
  return known !== null && known.country === country ? known : EVERYWHERE; // never the numbers of the country chosen before
}
