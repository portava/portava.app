/** Seals the tax number of a Buddy before it goes into the database (seller_tax_records). AES-256-GCM with the key SELLER_TAX_KEY,
 * which is on the server only. The person and the country are bound into it, so a sealed number moved to another row opens nowhere. */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const TAX_KEY = 'SELLER_TAX_KEY', MIN_KEY = 32;
const keyOf = (env: NodeJS.ProcessEnv): Buffer | null => { const given = env[TAX_KEY] ?? ''; return given.length >= MIN_KEY ? Buffer.from(hkdfSync('sha256', given, '', 'seller-tax:v1', 32)) : null; };
const bound = (sellerId: string, market: string) => Buffer.from(`${sellerId}|${market}`);
export function sealTaxNumber(value: string, sellerId: string, market: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = keyOf(env); if (!key) throw new Error(`${TAX_KEY} is missing: a tax number is never stored open`);
  const plain = value.trim(); if (plain.length < 4 || plain.length > 40) throw new Error('that is no tax number');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(bound(sellerId, market));
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), sealed].map(part => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}
/** Null when it cannot be opened: another key, another person, or changed. */
export function openTaxNumber(sealed: string, sellerId: string, market: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const key = keyOf(env), parts = sealed.split('.'); if (!key || parts.length !== 4 || parts[0] !== 'v1') return null;
  try { const [iv, tag, body] = parts.slice(1).map(part => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer], decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 }); decipher.setAAD(bound(sellerId, market)); decipher.setAuthTag(tag); return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'); }
  catch { return null; }
}
