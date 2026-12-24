/** A number with its unit, used through src/i18n/format.ts. "Tiny" is written without a space in English ("800m"). */
export const units = {
  km: '{number} km',
  m: '{number} m',
  kmTiny: '{number}km',
  mTiny: '{number}m',
  kmAway: '{number} km away',
  mAway: '{number} m away',
  thousand: '{number}K',
  thousandSmall: '{number}k',
  million: '{number}M',
  billion: '{number}B',
  percent: '{number}%',
  amountWithCode: '{code} {amount}',
} as const;
