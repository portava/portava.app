import { appLocale, formatUsd } from '../i18n/index.ts'; /** A Buddy's balance can be below zero after a lost dispute, and every screen writes it the same way. */
export const signedUsd = (usd: number) => (usd < 0 && appLocale() === 'en' ? `−${formatUsd(Math.abs(usd).toFixed(2))}` : formatUsd(usd.toFixed(2)));
