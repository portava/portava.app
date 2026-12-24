import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number} km',
  m: '{number} m',
  kmTiny: '{number} km',
  mTiny: '{number} m',
  kmAway: 'cách {number} km',
  mAway: 'cách {number} m',
  thousand: '{number}K',
  thousandSmall: '{number}K',
  million: '{number} Tr',
  billion: '{number} tỷ',
  percent: '{number}%',
  amountWithCode: '{amount} {code}',
};
