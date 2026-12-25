/**
 * Videos put together by hand, laid out as a phone writes them: first the content, then the tables, which point into it.
 * Unless a test says otherwise, a place is in the notes of the picture track and in a track that the camera adds.
 */
export const PLACE = '+48.8577+002.2950/';
export const latin1 = (text: string) => Buffer.from(text, 'latin1');
export const u32 = (...numbers: number[]) => {
  const bytes = Buffer.alloc(4 * numbers.length);
  numbers.forEach((number, i) => bytes.writeUInt32BE(number, 4 * i));
  return bytes;
};
export const box = (type: string, ...body: Buffer[]) => Buffer.concat([u32(8 + Buffer.concat(body).length), latin1(type), ...body]);

/** One part of a picture behind its size. This kind is a piece of the picture, in H.264 and in H.265. */
export const part = (body: string | Buffer, kind: number[] = [1]) => {
  const bytes = Buffer.concat([Buffer.from(kind), typeof body === 'string' ? latin1(body) : body]);
  return Buffer.concat([u32(bytes.length), bytes]);
};
const [first, second] = [part('PICTURE-1a|'), part('PICTURE-1b|')];
/** The pictures before the camera's positions, and the one behind them. */
export const PICTURES = [Buffer.concat([first, second]), part('PICTURE-2|')];

const inTwoBytes = (body: string) => Buffer.concat([Buffer.from([0, body.length]), latin1(body)]);
/** How the pictures are packed: sizes of four bytes, and one part of each of the two kinds that every picture needs. */
export const AVC = box('avcC', Buffer.from([1, 100, 0, 31, 255, 225]), inTwoBytes('\x67SPS'), Buffer.from([1]), inTwoBytes('\x68PPS'));
/** The same in H.265, where the list can hold any part. */
export const hevc = (...parts: string[]) => box('hvcC', Buffer.alloc(21), Buffer.from([255, parts.length]), ...parts.map((one) => Buffer.concat([Buffer.from([0, 0, 1]), inTwoBytes(one)])));

/** A piece of the content: where it lies in the file, and the sizes of its samples. */
interface Chunk { at: number; samples: number[] }
/** Boxes that are put beside the ones a player needs, at every depth of a track. `entry`: in the description of the samples. */
export type Beside = Partial<Record<'trak' | 'mdia' | 'minf' | 'stbl' | 'entry', Buffer[]>>;
/** The kind of picture or sound, how it is packed, and what stands before that. */
export type Format = [kind: string, packing: Buffer, head?: Buffer];
interface TrackOptions {
  beside?: Beside;
  format?: Format;
  /** 64-bit positions. */
  long?: boolean;
  /** All samples have this size, and only that is written down. */
  alike?: number;
}
export function track(holds: string, chunks: Chunk[], { beside = {}, format, long = false, alike = 0 }: TrackOptions = {}): Buffer {
  const sizes = chunks.flatMap(({ samples }) => samples);
  const [name, packing, head = Buffer.alloc(holds === 'vide' ? 78 : 28)] = format ?? (holds === 'vide' ? ['avc1', AVC] : ['mp4a', box('esds', u32(0))]);
  if (holds === 'vide') head.write('Camera of Ana', 43);
  const tables = box('stbl', box('stsd', u32(0, 1), box(name, head, packing, ...beside.entry ?? [])), ...beside.stbl ?? [],
    box('stsz', u32(0, alike, sizes.length, ...(alike ? [] : sizes))),
    box('stsc', u32(0, chunks.length, ...chunks.flatMap(({ samples }, i) => [i + 1, samples.length, 1]))),
    long ? box('co64', u32(0, chunks.length, ...chunks.flatMap(({ at }) => [0, at]))) : box('stco', u32(0, chunks.length, ...chunks.map(({ at }) => at))));
  const handler = box('hdlr', u32(0, 0), latin1(holds), u32(0, 0, 0), latin1('Track of Ana'));
  return box('trak', box('tkhd', dates(long), u32(7)), ...beside.trak ?? [],
    box('mdia', box('mdhd', dates(long), u32(1)), handler, ...beside.mdia ?? [], box('minf', ...beside.minf ?? [], tables)));
}
/** When it was made and changed, in both forms there are. */
export const MADE = 0xe6a1b2c3;
const dates = (long: boolean) => (long ? u32(1 << 24, 0, MADE, 0, MADE) : u32(0, MADE, MADE));

interface VideoOptions {
  /** `qt  ` for an iPhone. */
  brand?: string;
  /** Boxes before the content, beside the tracks, in the picture track, and behind everything else. */
  before?: Buffer[];
  movie?: Buffer[];
  notes?: Buffer[];
  after?: Buffer[];
  /** Deeper in the picture track. */
  beside?: Beside;
  /** What the picture track holds, in place of H.264. */
  format?: Format;
  /** A part in front of the last picture. */
  noted?: Buffer;
  /** Content behind the last picture. */
  tail?: string;
  /** The kind of the track that the camera adds, or null for none. Its content is there all the same. */
  data?: string | null;
  /** That track, made by the test. It is told where its content lies. */
  tables?: (at: number) => Buffer;
  long?: boolean;
  /** The size of every sample of the sound. */
  sound?: number;
}
export function video({
  brand = 'isom', before = [], movie = [], notes = [box('udta', box('\xa9xyz', latin1(PLACE)))], after = [], beside, format, noted = latin1(''), tail = '',
  data = 'mebx', tables, long = false, sound = 0,
}: VideoOptions = {}) {
  const [there, nowhere] = [`{"at":"${PLACE}"}`, '{"at":"none yet"}'];
  const last = Buffer.concat([noted, PICTURES[1]]);
  const pieces = [PICTURES[0], latin1(there + nowhere), latin1('SOUND-1|'), latin1(there), last, latin1(tail)];
  const front = Buffer.concat([box('ftyp', latin1(brand), u32(512)), ...before]);
  const content = Buffer.concat(pieces);
  const head = long ? Buffer.concat([u32(1), latin1('mdat'), u32(0, 16 + content.length)]) : Buffer.concat([u32(8 + content.length), latin1('mdat')]);
  /** Where each of the pieces begins. */
  const at = pieces.map((_, i) => front.length + head.length + Buffer.concat(pieces.slice(0, i)).length);
  const camera = tables ? [tables(at[1])] : data === null ? []
    : [track(data, [{ at: at[1], samples: [there.length, nowhere.length] }, { at: at[3], samples: [there.length] }], { long })];
  const file = Buffer.concat([front, head, content, box('moov', box('mvhd', dates(long), u32(1000)),
    track('vide', [{ at: at[0], samples: [first.length, second.length] }, { at: at[4], samples: [last.length] }], { long, format, beside: { ...beside, trak: [box('edts', u32(0)), ...notes, ...beside?.trak ?? []] } }), ...camera,
    track('soun', [{ at: at[2], samples: sound ? Array(8 / sound).fill(sound) : [8] }], { long, alike: sound }), ...movie), ...after]);
  return { file, at };
}
