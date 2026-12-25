import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number} km',
  m: '{number} m',
  kmTiny: '{number} km',
  mTiny: '{number} m',
  kmAway: 'ห่างออกไป {number} km',
  mAway: 'ห่างออกไป {number} m',
  thousand: '{number}K',
  thousandSmall: '{number}K',
  million: '{number} ล้าน',
  billion: '{number} พันล้าน',
  percent: '{number}%',
  amountWithCode: '{amount} {code}',
};
