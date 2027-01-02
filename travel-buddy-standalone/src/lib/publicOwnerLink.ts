/** Owner-configured public destination. Never attach account data or credentials. */
export function publicOwnerLink(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')
      || url.hostname === 'localhost' || url.hash) return null;
    return url.toString();
  } catch { return null; }
}

/** Store links are static public pages. Check the same values in release tooling and in the app. */
export function publicStoreLink(raw: string | undefined): string | null {
  if (!raw || !/^https:\/\/[^/]/i.test(raw) || /[\\\s?#]/.test(raw)) return null;
  const link = publicOwnerLink(raw);
  if (!link) return null;
  const { hostname, port } = new URL(link);
  if (port || hostname.length > 253 || /^[\d.]+$/.test(hostname)) return null;
  if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  if (/(?:^|\.)(?:example\.(?:com|net|org)|localhost|local|example|invalid|test|internal|onion|home\.arpa)$/i.test(hostname)) return null;
  return link;
}
