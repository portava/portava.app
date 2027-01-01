/**
 * The postcard queue uses resumable parts and OS background transfers.
 * A single signed PUT is still available for servers without multipart
 * support. The queue also recovers drafts when this switch is disabled.
 *
 * Read the flag synchronously at launch so restored jobs and newly created
 * jobs use the same transport before the first network response.
 *
 * Android uses the upload service when the native bridge is installed.
 * iOS uses a background URLSession. Without a supported native transport
 * the client can still transfer data while the app is in the foreground.
 *
 * When changing the default, verify both recovery paths on a device.
 * Check that a part completes with the app backgrounded and that a new
 * process resumes the job from the server's list of stored parts.
 * Message attachments and trip covers use separate upload paths.
 */

const DEFAULT_ENABLED = true;

let _testOverride: boolean | null = null;

/** Test seam — force the switch on/off. Pass null to restore the shipped default. */
export function _setTestResumableUploadFlag(value: boolean | null): void {
  _testOverride = value;
}

export function isResumableMediaUploadEnabled(): boolean {
  if (_testOverride !== null) return _testOverride;
  return DEFAULT_ENABLED;
}
