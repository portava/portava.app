/**
 * SHIPS OFF: each postcard file is one signed PUT in the foreground, and the
 * queue still recovers drafts. Switched on, it uses resumable parts and OS
 * background transfers, with one PUT for servers without multipart support.
 *
 * Read the flag synchronously at launch so restored jobs and newly created
 * jobs use the same transport before the first network response.
 *
 * When on, Android uses the upload service if the native bridge is installed.
 * iOS uses a background URLSession. Without a supported native transport
 * the client can still transfer data while the app is in the foreground.
 *
 * When changing the default, verify both recovery paths on a device.
 * Check that a part completes with the app backgrounded and that a new
 * process resumes the job from the server's list of stored parts.
 * Message attachments and trip covers use separate upload paths.
 */

const DEFAULT_ENABLED = false;

let _testOverride: boolean | null = null;

/** Test seam — force the switch on/off. Pass null to restore the shipped default. */
export function _setTestResumableUploadFlag(value: boolean | null): void {
  _testOverride = value;
}

export function isResumableMediaUploadEnabled(): boolean {
  if (_testOverride !== null) return _testOverride;
  return DEFAULT_ENABLED;
}
