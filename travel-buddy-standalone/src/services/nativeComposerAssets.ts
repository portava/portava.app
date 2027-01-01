import { newClientEventId } from './clientEventId.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';
export interface DraftFileSystem {
  documentDirectory: string | null;
  makeDirectoryAsync(uri: string, options: { intermediates: boolean }): Promise<void>;
  copyAsync(options: { from: string; to: string }): Promise<void>;
  deleteAsync(uri: string, options: { idempotent: boolean }): Promise<void>;
  getInfoAsync(uri: string): Promise<{ exists: boolean }>;
}
function prefix(fs: DraftFileSystem, accountId: string): string {
  if (!fs.documentDirectory) throw new Error('Draft media storage is unavailable.');
  return `${fs.documentDirectory}composer-drafts/${encodeURIComponent(accountId)}/`;
}
// iOS can move Documents into a new application container during an update.
// Never read or delete from the former container. Resolve a generated name
// only under this account's current draft directory.
const iosDocuments = /^file:\/\/\/(?:private\/)?var\/mobile\/Containers\/Data\/Application\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/Documents\//i;
const draftName = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:\.(?:jpe?g|png|webp|heic|heif|mp4|mov|m4v))?$/i;

function resolveOwnedAsset(fs: DraftFileSystem, uri: string, accountId: string): string | null {
  const folder = prefix(fs, accountId);
  if (uri.startsWith(folder)) {
    return draftName.test(uri.slice(folder.length)) ? uri : null;
  }
  const previous = iosDocuments.exec(uri)?.[0];
  if (!previous || !fs.documentDirectory || !iosDocuments.test(fs.documentDirectory)) return null;
  const oldFolder = previous + folder.slice(fs.documentDirectory.length);
  if (!uri.startsWith(oldFolder)) return null;
  const name = uri.slice(oldFolder.length);
  return draftName.test(name) ? folder + name : null;
}

export async function preserveNativeDraftAsset(fs: DraftFileSystem, uri: string, owner: MessagingOwnerRequest): Promise<string> {
  if (!owner.isCurrent()) throw new Error('The draft account changed.');
  const folder = prefix(fs, owner.ownerId);
  const owned = resolveOwnedAsset(fs, uri, owner.ownerId);
  if (owned) return owned;
  if (uri.includes('/composer-drafts/')) throw new Error('Invalid draft media path.');
  await fs.makeDirectoryAsync(folder, { intermediates: true });
  // Keep only a codec extension, never the user-selected filename.
  const extension = /\.(jpg|jpeg|png|webp|heic|heif|mp4|mov|m4v)$/i.exec(uri.split(/[?#]/)[0]!)?.[0]?.toLowerCase() ?? '';
  const path = `${folder}${newClientEventId()}${extension}`;
  try { await fs.copyAsync({ from: uri, to: path }); }
  catch { await fs.deleteAsync(path, { idempotent: true }).catch(() => {}); throw new Error('Draft media could not be saved.'); }
  if (!owner.isCurrent()) { await fs.deleteAsync(path, { idempotent: true }); throw new Error('The draft account changed.'); }
  return path;
}
export async function discardNativeDraftAsset(fs: DraftFileSystem, uri: string, accountId: string): Promise<void> {
  const target = resolveOwnedAsset(fs, uri, accountId);
  if (target) await fs.deleteAsync(target, { idempotent: true });
}
export async function restoreNativeDraftAsset(fs: DraftFileSystem, uri: string, accountId: string): Promise<string> {
  const target = resolveOwnedAsset(fs, uri, accountId);
  if (!target || !(await fs.getInfoAsync(target)).exists) throw new Error('Saved media is missing on this device.');
  return target;
}
