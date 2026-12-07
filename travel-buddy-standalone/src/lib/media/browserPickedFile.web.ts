import type { ImagePickerAsset } from 'expo-image-picker';
import { IMAGE_MAX_SIZE_BYTES, VIDEO_MAX_DURATION_SECONDS, VIDEO_MAX_SIZE_BYTES } from '../../constants/mediaLimits.ts';
import { IMAGE_MAX_EDGE_PX, IMAGE_QUALITY_STEPS, isVideoAsset, uploadMimeFor } from './normalizeUpload.core.ts';

/** Decode the still locally so recipients can see iPhone photos on any supported browser. */
async function browserHeicPhoto(file: File) {
  if (file.size > IMAGE_MAX_SIZE_BYTES) throw new Error('Choose a photo under 10 MB.');
  const { heicTo } = require('heic-to/csp') as typeof import('heic-to/csp');
  const bitmap = await heicTo({ blob: file, type: 'bitmap' });
  try {
    const scale = Math.min(1, IMAGE_MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser could not prepare the photo. Choose a JPEG or PNG.');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of IMAGE_QUALITY_STEPS) {
      const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg?.size && jpeg.size <= IMAGE_MAX_SIZE_BYTES) {
        const name = file.name.replace(/\.(heic|heif)$/i, '') + '.jpg';
        return { file: new File([jpeg], name, { type: 'image/jpeg' }), width: canvas.width, height: canvas.height };
      }
    }
    throw new Error('Choose a smaller photo.');
  } finally {
    bitmap.close();
  }
}

/** Prepare the selected file once so retries send identical bytes, including after a partial upload. */
export async function browserPickedFile(file: File): Promise<ImagePickerAsset> {
  const source = { uri: file.name, fileName: file.name, mimeType: file.type };
  const mimeType = uploadMimeFor(source);
  let ready = file;
  let width = 0;
  let height = 0;
  let duration: number | null = null;
  if (/^image\/hei[cf](?:-sequence)?$/i.test(mimeType)) {
    const photo = await browserHeicPhoto(file);
    ready = photo.file;
    width = photo.width;
    height = photo.height;
  } else if (mimeType === 'video/webm') {
    if (file.size > VIDEO_MAX_SIZE_BYTES) throw new Error('Choose a video smaller than 50 MB.');
    // AVFoundation cannot play the WebM container. Keep conversion on the browser that picked it.
    const { Input, BlobSource, WEBM, Output, Mp4OutputFormat, BufferTarget, Conversion } = require('mediabunny') as typeof import('mediabunny');
    const input = new Input({ formats: [WEBM], source: new BlobSource(file) });
    try {
      const [videoTracks, audioTracks] = await Promise.all([input.getVideoTracks(), input.getAudioTracks()]);
      if (videoTracks.length !== 1 || audioTracks.length > 1) throw new Error('Choose a clip with one video track and at most one audio track.');
      const [track] = videoTracks;
      const seconds = await input.computeDuration();
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > Math.max(...Object.values(VIDEO_MAX_DURATION_SECONDS))) {
        throw new Error('Choose a video up to two minutes long.');
      }
      const sourceWidth = await track.getDisplayWidth();
      const sourceHeight = await track.getDisplayHeight();
      if (!sourceWidth || !sourceHeight || sourceWidth * sourceHeight > 4096 * 2160) throw new Error('Choose a video up to 4K.');
      const scale = Math.min(1, 1920 / Math.max(sourceWidth, sourceHeight));
      width = Math.max(2, Math.round(sourceWidth * scale / 2) * 2);
      height = Math.max(2, Math.round(sourceHeight * scale / 2) * 2);
      const target = new BufferTarget();
      const output = new Output({ format: new Mp4OutputFormat(), target });
      const conversion = await Conversion.init({
        input, output, tracks: 'all', tags: {},
        video: { codec: 'avc', width, height, fit: 'contain', bitrate: 2_500_000 },
        audio: { codec: 'aac', bitrate: 128_000 },
      });
      if (!conversion.isValid || conversion.discardedTracks.length) {
        throw new Error('This browser cannot convert every track. Choose an MP4 or MOV file.');
      }
      await conversion.execute();
      if (!target.buffer || target.buffer.byteLength > VIDEO_MAX_SIZE_BYTES) throw new Error('Choose a smaller video.');
      ready = new File([target.buffer], file.name.replace(/(?:\.webm)?$/i, '.mp4'), { type: 'video/mp4' });
      duration = seconds * 1000; // Expo pickers express duration in milliseconds.
    } finally {
      input.dispose();
    }
  }
  return {
    uri: URL.createObjectURL(ready), file: ready, fileName: ready.name, fileSize: ready.size,
    mimeType: ready === file ? mimeType : ready.type, type: isVideoAsset(source) ? 'video' : 'image',
    width, height, duration, assetId: null, base64: null, exif: null,
  };
}
