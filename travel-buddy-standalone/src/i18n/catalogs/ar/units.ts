import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number} كم',
  m: '{number} م',
  kmTiny: '{number} كم',
  mTiny: '{number} م',
  kmAway: 'على بُعد {number} كم',
  mAway: 'على بُعد {number} م',
  thousand: '{number} ألف',
  thousandSmall: '{number} ألف',
  million: '{number} مليون',
  billion: '{number} مليار',
  percent: '{number}%',
  amountWithCode: '{amount} {code}',
};
