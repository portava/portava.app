/** Every place in the source that writes a file into Storage, with the folder it writes to.
 *
 * Account deletion reads the folders of the leaving person for files that no row names
 * (services/accountDeletion/ownFolders.ts). It can only do that for folders it knows. A
 * new place fails accountDeletionOwnFolders.test.ts until it is listed here, by somebody
 * who looked whose files it writes. `<id>` stands for the id of the person: a folder with
 * it has to be one that the deletion reads. Any other folder needs a reason. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface StorageWriter {
  /** File, method and first argument, as `storageWrites` finds them. */
  call: string;
  bucket: string;
  folder: string;
  /** Where the source builds that name: a file and a piece of it. */
  built: readonly [file: string, text: string];
  /** For a folder without `<id>`: why it is nobody's. */
  nobody?: string;
}
const RECORD = 'names a media record and no person. It goes with that record', ART = 'artwork for everybody, drawn or uploaded by us';

export const STORAGE_WRITERS: readonly StorageWriter[] = [
  // Photos, videos and what the server puts beside them.
  { call: 'routes/posts.ts upload(path)', bucket: 'post-media', folder: '<id>/', built: ['routes/posts.ts', '`${user.id}/${Date.now()}`'] },
  { call: 'routes/posts.ts upload(path)', bucket: 'post-media', folder: '<id>/composer-drafts/', built: ['routes/posts.ts', '`${user.id}/composer-drafts/${operation}`'] },
  { call: 'routes/posts.ts upload(path)', bucket: 'post-media', folder: '<id>/capture-stamps/', built: ['services/stamps/recordingCapture.ts', '`${owner}/capture-stamps/${token.id}.${extension}`'] },
  { call: 'routes/posts.ts upload(thumbnailPath)', bucket: 'post-media', folder: '<id>/', built: ['routes/posts.ts', '`${basePath}.thumb.jpg`'] },
  { call: 'routes/posts.ts upload(feedPath)', bucket: 'post-media', folder: '<id>/', built: ['routes/posts.ts', '`${basePath}.feed.jpg`'] },
  { call: 'routes/mediaVideoPoster.ts upload(video.posterPath)', bucket: 'post-media', folder: '<id>/', built: ['lib/mediaPosterPath.ts', '`${storagePath}${POSTER_SUFFIX}`'] },
  { call: 'scripts/backfillFeedVariants.ts upload(variantPath)', bucket: 'post-media', folder: '<id>/', built: ['scripts/backfillFeedVariants.ts', 'variantPathFor(path)'] },
  { call: 'lib/media/vendors/mediaVendorStages.ts upload(stored)', bucket: 'post-media', folder: '<id>/', built: ['lib/media/vendors/mediaVendorStages.ts', 'captionTrackPathFor(subject.path)'] },
  // Postcards: a signed address for the whole file or for its parts, and what is made of them.
  { call: 'routes/postcards.ts createSignedUploadUrl(storagePath)', bucket: 'post-media', folder: '<id>/<post>/', built: ['routes/postcards.ts', '`${user.id}/${postId}/${mediaId}.${mimeInfo.ext}`'] },
  { call: 'routes/postcards.ts upload(storagePath)', bucket: 'post-media', folder: '<id>/<post>/', built: ['routes/postcards.ts', '`${user.id}/${postId}/${mediaId}.${mimeInfo.ext}`'] },
  { call: 'routes/postcards.ts upload(candidatePath)', bucket: 'post-media', folder: '<id>/<post>/', built: ['routes/postcards.ts', '`${storagePath}.feed.jpg`'] },
  { call: 'routes/postcardMediaTransport.ts upload(thumbnailPath)', bucket: 'post-media', folder: '<id>/<post>/', built: ['routes/postcardMediaTransport.ts', 'posterPathFor(slot.storage_path)'] },
  { call: 'routes/postcardMediaTransport.ts upload(slot.storage_path)', bucket: 'post-media', folder: '<id>/<post>/', built: ['routes/postcards.ts', '`${user.id}/${postId}/${mediaId}.${mimeInfo.ext}`'] },
  { call: 'lib/postcardMediaTransport.ts createSignedUploadUrl(partPathFor(storagePath, index))', bucket: 'post-media', folder: '<id>/<post>/<media>.parts/', built: ['lib/postcardMediaTransport.ts', '`${partsFolderFor(storagePath)}/${partName(index)}`'] },
  { call: 'lib/postcardMediaTransport.ts createSignedUploadUrl(partPathFor(storagePath, index))', bucket: 'post-media', folder: 'message-upload-parts/<id>/<upload>.parts/', built: ['routes/messageMediaTransport.ts', '`${MESSAGE_PARTS_PREFIX}/${userId}/${uploadId.toLowerCase()}`'] },
  // Messages.
  { call: 'routes/telegraphVoice.ts upload(path)', bucket: 'post-media', folder: '<id>/voice/', built: ['routes/telegraphVoice.ts', '`${user.id}/voice/${Date.now()}.${sniffed.ext}`'] },
  { call: 'services/telegraph/forwardAttachments.ts upload(path)', bucket: 'post-media', folder: '<id>/telegraph-forwards/<job>/', built: ['services/telegraph/forwardAttachments.ts', '`${input.actorId}/telegraph-forwards/${id}/${i}`'] },
  { call: 'services/telegraph/forwardAttachments.ts upload(thumbPath)', bucket: 'post-media', folder: '<id>/telegraph-forwards/<job>/', built: ['services/telegraph/forwardAttachments.ts', '`${path}.thumb.jpg`'] },
  // The profile.
  { call: 'routes/profile.ts upload(path)', bucket: 'profile-media', folder: 'avatars/<id>/', built: ['routes/profile.ts', '`avatars/${user.id}/${uuid}.${prepped.img.ext}`'] },
  { call: 'routes/profile.ts upload(path)', bucket: 'profile-media', folder: 'covers/<id>/', built: ['routes/profile.ts', '`covers/${user.id}/cover.${prepped.img.ext}`'] },
  // Pictures and videos a person had generated.
  { call: 'lib/media/generation/service.ts upload(path)', bucket: 'generated-media-private', folder: '<id>/<job>/', built: ['lib/media/generation/service.ts', '`${job.owner_user_id}/${job.id}/output.${job.kind === "image" ? "webp" : "mp4"}`'] },

  { call: 'services/media/MediaLifecycleService.ts copy(source.sourcePath)', bucket: 'post-media', folder: '_retained/<record>/', built: ['services/media/MediaLifecycleService.ts', '`_retained/${assetId}/${generation}/original`'], nobody: RECORD },
  { call: 'services/media/MediaLifecycleService.ts copy(source.sourcePath)', bucket: 'post-media', folder: '_recovered/<record>/', built: ['migrations/4041_media_recovery_retention.sql', "'_recovered/'"], nobody: RECORD },
  { call: 'services/media/AuthoredCaptionsService.ts upload(captionArtifactPath(asset.id, asset.version, revisionKey))', bucket: 'post-media', folder: 'manual-captions/<record>/', built: ['services/media/AuthoredCaptionsService.ts', '`manual-captions/${assetId}/v${version}-${revisionKey}.json`'], nobody: RECORD },
  { call: 'lib/media/captions/whisperCaptionHandler.ts upload(path)', bucket: 'post-media', folder: 'manual-captions/<record>/', built: ['services/media/CaptionDraftService.ts', '`manual-captions/${assetId}/asr-v${version}-${consentId}-${draftId}.json`'], nobody: RECORD },
  { call: 'lib/media/captions/translationArtifactStore.ts upload(artifact.storage_path)', bucket: 'post-media', folder: 'manual-captions/<record>/', built: ['lib/media/captions/translationArtifactStore.ts', '`manual-captions/${intent.asset_id}/'], nobody: RECORD },
  { call: 'lib/media/dubbing/store.ts upload(storagePath)', bucket: 'a bucket of its own, set by the operator', folder: 'synthetic-dubbing/', built: ['lib/media/dubbing/store.ts', '`synthetic-dubbing/${id}.wav`'], nobody: 'named by media_dubbing_artifacts, which goes with the media record' },
  { call: 'lib/visuals/service.ts upload(path)', bucket: 'post-media', folder: 'generated-visuals/<kind>/<event, trip or place>/', built: ['lib/visuals/service.ts', '`generated-visuals/${job.entity_type}/${job.entity_id}/${visualId}/${d.key}.webp`'], nobody: 'a picture we drew of an event, a trip or a place, which belongs to that' },
  { call: 'lib/stamps/generationWorker.ts upload(path)', bucket: 'stamp-artwork', folder: 'catalog/<stamp>/', built: ['lib/stamps/generationWorker.ts', '`catalog/${catalogId}/${versionId}.png`'], nobody: ART },
  { call: 'services/safety/childSafety.ts move(file.path)', bucket: 'post-media', folder: '_retained/child-safety/<incident>/', built: ['services/safety/childSafety.ts', '`_retained/child-safety/${id}/${at}`'], nobody: 'evidence that a trained person preserved. It is held on purpose after the account is gone (child_safety.sql)' },
  { call: 'services/retention/legalHolds.ts copy(file.path)', bucket: 'post-media', folder: '_retained/legal-hold/<hold>/', built: ['services/retention/legalHolds.ts', '`_retained/legal-hold/${hold}/${copied.length}`'], nobody: 'copies of what a legal hold keeps. They stay on purpose after the account is gone, and go when the hold is over (records_and_requests.sql)' },
  { call: 'services/safety/childSafety.ts move(back.to)', bucket: 'post-media', folder: 'where the file was before', built: ['services/safety/childSafety.ts', 'back.from'], nobody: 'the same file goes back to its old name when another one could not be moved' },
  { call: 'routes/stampCatalog.ts upload(path)', bucket: 'stamp-artwork', folder: 'catalog/<stamp>/', built: ['routes/stampCatalog.ts', '`catalog/${id}/${versionId}.${ext}`'], nobody: ART },
  { call: 'routes/stampCatalog.ts upload(fullPath)', bucket: 'stamp-artwork', folder: 'catalog/<stamp>/', built: ['routes/stampCatalog.ts', '`catalog/${id}/${newVersionId}.png`'], nobody: ART },
  { call: 'routes/stampCatalog.ts upload(thumbPath)', bucket: 'stamp-artwork', folder: 'catalog/<stamp>/', built: ['routes/stampCatalog.ts', '`catalog/${id}/${newVersionId}_thumb.png`'], nobody: ART },
  { call: 'scripts/rehearsePostMediaRevocation.ts fetch(`${origin}/storage/v1/object/${bucket}/${path}`)', bucket: 'post-media', folder: 'a fixture', built: ['scripts/rehearsePostMediaRevocation.ts', 'ensureFixtureObject'], nobody: 'a tiny made-up picture, for a project that exists only for the rehearsal' },
];

/** Calls by the same name on something else than Storage. */
export const OTHER_CALLS: Readonly<Record<string, string>> = {
  'lib/intelEvidenceCapture.ts copy(padded)': 'a Buffer', 'lib/media/dubbing/render.ts copy(samples)': 'a Buffer',
};

const WRITES = new Set(['upload', 'uploadToSignedUrl', 'createSignedUploadUrl', 'move', 'copy']);
/** The writes in one source text: a call of one of the methods above, `update` on a bucket,
 * and a request that sends something to Storage's own address. The address guard only wraps
 * these methods and writes nothing itself. */
export function writesIn(file: string, text: string): string[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), found: string[] = [];
  const plain = (node: ts.Node | undefined) => (node?.getText(tree) ?? '').replace(/\s+/g, ' ');
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const called = node.expression, method = ts.isPropertyAccessExpression(called) ? called.name.text : ts.isIdentifier(called) ? called.text : '';
      const on = ts.isPropertyAccessExpression(called) ? plain(called.expression) : '';
      if (ts.isPropertyAccessExpression(called) && (WRITES.has(method) || method === 'update' && /\bstorage\b[^;]*\bfrom\(|\bbucket$/i.test(on))) found.push(`${file} ${method}(${plain(node.arguments[0])})`);
      if (method === 'fetch' && /\/storage\/v1\/(?:object|upload|s3)/.test(plain(node.arguments[0])) && /method: ['"](?:POST|PUT)['"]/.test(plain(node.arguments[1])) && !/\/object\/(?:list|sign|info)/.test(plain(node.arguments[0]))) found.push(`${file} fetch(${plain(node.arguments[0])})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

export const SOURCE = new URL('../../', import.meta.url).pathname;
/** Every write in the source of the server, its scripts included, its tests left out. */
export function storageWrites(folder = SOURCE): string[] {
  const files = (readdirSync(folder, { recursive: true }) as string[]).filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.|\.d\.[cm]?ts$|(?:^|\/)(?:test|__tests__)\//.test(file)).sort();
  return files.flatMap(file => { const text = readFileSync(join(folder, file), 'utf8'); return /upload|\.(?:move|copy)\(|storage/i.test(text) ? writesIn(file, text) : []; });
}
