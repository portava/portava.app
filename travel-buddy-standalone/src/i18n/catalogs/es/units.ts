import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number} km',
  m: '{number} m',
  kmTiny: '{number} km',
  mTiny: '{number} m',
  kmAway: 'a {number} km',
  mAway: 'a {number} m',
  thousand: '{number} mil',
  thousandSmall: '{number} mil',
  million: '{number} M',
  billion: '{number} mil M',
  percent: '{number} %',
  amountWithCode: '{amount} {code}',
};
