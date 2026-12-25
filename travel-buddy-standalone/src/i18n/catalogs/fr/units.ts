import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number} km',
  m: '{number} m',
  kmTiny: '{number} km',
  mTiny: '{number} m',
  kmAway: 'à {number} km',
  mAway: 'à {number} m',
  thousand: '{number} k',
  thousandSmall: '{number} k',
  million: '{number} M',
  billion: '{number} Md',
  percent: '{number} %',
  amountWithCode: '{amount} {code}',
};
