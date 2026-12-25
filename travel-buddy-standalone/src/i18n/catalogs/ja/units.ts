import type { units as en } from '../en/units.ts';
import type { Translation } from '../../core.ts';

export const units: Translation<typeof en> = {
  km: '{number}km',
  m: '{number}m',
  kmTiny: '{number}km',
  mTiny: '{number}m',
  kmAway: 'ここから{number}km',
  mAway: 'ここから{number}m',
  thousand: '{number}千',
  thousandSmall: '{number}千',
  million: '{number}百万',
  billion: '{number}十億',
  percent: '{number}%',
  amountWithCode: '{code} {amount}',
};
