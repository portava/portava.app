/**
 * "Download your data" (Settings → Account) — GET /api/me/export, written to a
 * JSON file and handed to the share sheet, so the person can save it to Files,
 * mail it to themselves, or AirDrop it.
 *
 * The server builds the file all-or-nothing (api-server lib/personalDataExport.ts):
 * a 200 is the whole export, anything else is no export. This module keeps that
 * line: it never writes or shares a file from a failed response.
 */
import { Share } from 'react-native';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';

export type DataExportError = 'not_configured' | 'unauthenticated' | 'rate_limited' | 'network' | 'server' | 'share_failed';

export type DataExportResult =
  | { ok: true; sections: number; complete: boolean }
  | { ok: false; error: DataExportError };

/** The device seams, injected so the flow runs under jest without native modules. */
export interface DataExportDeps {
  fetch: typeof fetch;
  owner: () => MessagingOwnerRequest | null;
  token: (owner: MessagingOwnerRequest) => Promise<string | null>;
  removeFile: (uri: string) => Promise<void>;
  apiBase: () => string;
  configured: () => boolean;
  /** Write `text` to a new file named `filename`; returns its uri. */
  writeFile: (filename: string, text: string) => Promise<string>;
  /** Open the share sheet for a file; false when this device has no file sharing. */
  shareFile: (uri: string, current: () => boolean) => Promise<boolean>;
  /** Fallback where file sharing is unavailable (web). */
  shareText: (title: string, text: string) => Promise<void>;
}

let exportSequence = 0;
const defaultDeps: DataExportDeps = {
  fetch: (input, init) => fetch(input, init),
  owner: captureMessagingOwnerRequest,
  token: messagingOwnerToken,
  apiBase: () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '',
  configured: () => isSupabaseConfigured,
  writeFile: async (filename, text) => {
    const fs = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    if (!fs.cacheDirectory) throw new Error('No private cache directory');
    // Keep the human filename. Different requests must never share a path.
    const directory = `${fs.cacheDirectory}export-${Date.now()}-${++exportSequence}/`;
    await fs.makeDirectoryAsync(directory);
    try {
      await fs.writeAsStringAsync(directory + filename, text);
      return directory + filename;
    } catch (error) {
      await fs.deleteAsync(directory, { idempotent: true }).catch(() => {});
      throw error;
    }
  },
  removeFile: async uri => {
    const fs = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const directory = uri.slice(0, uri.lastIndexOf('/') + 1);
    if (!fs.cacheDirectory || !directory.startsWith(fs.cacheDirectory)
      || !/^export-\d+-\d+\/$/.test(directory.slice(fs.cacheDirectory.length))) return;
    await fs.deleteAsync(directory, { idempotent: true });
  },
  shareFile: async (uri, current) => {
    const Sharing = require('expo-sharing') as typeof import('expo-sharing');
    if (!(await Sharing.isAvailableAsync()) || !current()) return false;
    await Sharing.shareAsync(uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'Your Portava data' });
    return true;
  },
  shareText: async (title, text) => { await Share.share({ title, message: text }); },
};

/** `portava-data-2026-11-04.json`, from the file's own generatedAt. */
export function exportFilename(generatedAt: unknown): string {
  const day = typeof generatedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(generatedAt)
    ? generatedAt.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  return `portava-data-${day}.json`;
}

export async function downloadMyData(
  deps: DataExportDeps = defaultDeps,
  owner: MessagingOwnerRequest | null = deps.owner(),
): Promise<DataExportResult> {
  if (!deps.configured() || !deps.apiBase()) return { ok: false, error: 'not_configured' };
  const refused = { ok: false, error: 'unauthenticated' } as const;
  if (!owner?.isCurrent()) return refused;
  const token = await deps.token(owner);
  if (!token || !owner.isCurrent()) return refused;

  let body: { userId?: unknown; version?: number; generatedAt?: unknown; sections?: unknown; complete?: unknown; format?: unknown };
  try {
    const res = await deps.fetch(`${deps.apiBase()}/api/me/export`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', credentials: 'omit', cache: 'no-store',
    });
    if (!owner.isCurrent()) return refused;
    if (res.redirected) return { ok: false, error: 'server' };
    if (res.status === 401) return { ok: false, error: 'unauthenticated' };
    if (res.status === 429) return { ok: false, error: 'rate_limited' };
    if (!res.ok) return { ok: false, error: 'server' };
    body = await res.json();
  } catch {
    return { ok: false, error: 'network' };
  }
  // A 200 that is not the export (a proxy page, a truncated body) is not a file to hand over.
  if (!owner.isCurrent()) return refused;
  if (body?.version !== 1 || body.format !== 'portava.personal-data-export' || !Array.isArray(body.sections)) return { ok: false, error: 'server' };
  if (body.userId !== owner.ownerId) return refused;

  const filename = exportFilename(body.generatedAt);
  const pretty = JSON.stringify(body, null, 2);
  let uri: string | undefined;
  try {
    uri = await deps.writeFile(filename, pretty);
    if (!owner.isCurrent()) return refused;
    const shared = await deps.shareFile(uri, owner.isCurrent);
    if (!owner.isCurrent()) return refused;
    if (!shared) await deps.shareText(filename, pretty);
  } catch {
    return { ok: false, error: 'share_failed' };
  } finally {
    if (uri) await deps.removeFile(uri).catch(() => {});
  }
  if (!owner.isCurrent()) return refused;
  return { ok: true, sections: body.sections.length, complete: body.complete === true };
}

/** What the person is told when the download did not happen. */
export function dataExportErrorMessage(error: DataExportError): string {
  switch (error) {
    case 'rate_limited': return 'You have downloaded your data a few times this hour. Please try again later.';
    case 'unauthenticated': return 'Please sign in again, then download your data.';
    case 'network': return 'Could not reach Portava. Check your connection and try again.';
    case 'share_failed': return 'Your data was ready, but it could not be saved or shared on this device. Please try again.';
    case 'not_configured': return 'Downloading your data is not available in this build.';
    default: return 'Your data could not be gathered right now. Nothing was sent; please try again.';
  }
}
