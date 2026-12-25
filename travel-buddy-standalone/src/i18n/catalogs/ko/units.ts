import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number}km',
  m: '{number}m',
  kmTiny: '{number}km',
  mTiny: '{number}m',
  kmAway: '{number}km 거리',
  mAway: '{number}m 거리',
  thousand: '{number}천',
  thousandSmall: '{number}천',
  million: '{number}백만',
  billion: '{number}십억',
  percent: '{number}%',
  amountWithCode: '{code} {amount}',
};
