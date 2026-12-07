import { browserPickedFile } from '../browserPickedFile.web.ts';

const mockHeicTo = jest.fn();
// NOTE: jsdom cannot decode a camera image. Supply the decoded bitmap at the codec boundary.
jest.mock('heic-to/csp', () => ({ heicTo: (...args: unknown[]) => mockHeicTo(...args) }));
const mockDispose = jest.fn();
const mockExecute = jest.fn(async () => {});
let mockDiscardedTracks: object[] = [];
// NOTE: jsdom has no WebCodecs runtime. Model the complete conversion boundary so this test can force a dropped audio track.
jest.mock('mediabunny', () => ({
  Input: class {
    getVideoTracks() { return [{ getDisplayWidth: () => 320, getDisplayHeight: () => 180 }]; }
    getAudioTracks() { return [{}]; }
    computeDuration() { return 2; }
    dispose() { mockDispose(); }
  },
  BlobSource: class {}, WEBM: {}, Output: class {}, Mp4OutputFormat: class {},
  BufferTarget: class { buffer = new Uint8Array([1, 2]).buffer; },
  Conversion: { init: async () => ({ isValid: true, discardedTracks: mockDiscardedTracks, execute: mockExecute }) },
}));

describe('browser picker prepares a single playable file for upload and retry', () => {
  const original = URL.createObjectURL;
  beforeEach(() => {
    mockDiscardedTracks = [];
    jest.clearAllMocks();
    URL.createObjectURL = jest.fn(() => 'blob:picked');
  });
  afterEach(() => { URL.createObjectURL = original; });

  it('resizes an iPhone still, sends JPEG bytes, and releases its bitmap', async () => {
    const close = jest.fn();
    mockHeicTo.mockResolvedValue({ width: 8000, height: 4000, close });
    const canvas = document.createElement('canvas');
    const context = { fillRect: jest.fn(), drawImage: jest.fn() };
    Object.defineProperty(canvas, 'getContext', { value: () => context });
    Object.defineProperty(canvas, 'toBlob', { value: (done: BlobCallback) => done(new Blob(['jpeg'], { type: 'image/jpeg' })) });
    const create = jest.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
    try {
      const asset = await browserPickedFile(new File(['heic'], 'Summer.HEIC'));
      expect(asset).toMatchObject({ fileName: 'Summer.jpg', mimeType: 'image/jpeg', width: 4096, height: 2048, type: 'image' });
      expect(asset.file?.type).toBe('image/jpeg');
      expect(close).toHaveBeenCalledTimes(1);
    } finally { create.mockRestore(); }
  });
  it('keeps photos as selected files, including when the browser omits the MIME type', async () => {
    const file = new File(['photo'], 'still.png');
    const asset = await browserPickedFile(file);
    expect(asset.file).toBe(file);
    expect(asset.mimeType).toBe('image/png');
    expect(asset.type).toBe('image');
    expect(mockExecute).not.toHaveBeenCalled();
  });
  it('hands the picker a correctly named MP4 with dimensions and Expo duration', async () => {
    const asset = await browserPickedFile(new File(['video'], 'clip.WEBM', { type: 'video/webm' }));
    expect(asset).toMatchObject({ fileName: 'clip.mp4', mimeType: 'video/mp4', fileSize: 2, width: 320, height: 180, duration: 2000 });
    expect((URL.createObjectURL as jest.Mock).mock.calls[0][0]).toBe(asset.file);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
  it('reports a discarded audio track before a silent copy can be posted', async () => {
    mockDiscardedTracks = [{ type: 'audio' }];
    await expect(browserPickedFile(new File(['video'], 'clip.webm'))).rejects.toThrow('every track');
    expect(mockExecute).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
