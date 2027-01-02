/**
 * What the bytes of a picture or a video say, for a file that leaves the app.
 *
 * The type that is stored with a highlight is only what some app once sent, and a server can answer with a page or an
 * error instead of a file. So the first bytes decide what it is.
 */
export interface MediaKind {
  video: boolean;
  ending: string;
  mimeType: string;
  /** Apple's name for the type. */
  UTI: string;
}

export const JPEG: MediaKind = { video: false, ending: 'jpg', mimeType: 'image/jpeg', UTI: 'public.jpeg' };
export const PNG: MediaKind = { video: false, ending: 'png', mimeType: 'image/png', UTI: 'public.png' };
const WEBP: MediaKind = { video: false, ending: 'webp', mimeType: 'image/webp', UTI: 'org.webmproject.webp' };
const HEIC: MediaKind = { video: false, ending: 'heic', mimeType: 'image/heic', UTI: 'public.heic' };
const MP4: MediaKind = { video: true, ending: 'mp4', mimeType: 'video/mp4', UTI: 'public.mpeg-4' };
const MOV: MediaKind = { video: true, ending: 'mov', mimeType: 'video/quicktime', UTI: 'com.apple.quicktime-movie' };
const WEBM: MediaKind = { video: true, ending: 'webm', mimeType: 'video/webm', UTI: 'org.webmproject.webm' };

const text = (file: Uint8Array, from: number, to: number) => String.fromCharCode(...file.subarray(from, to));

/** Null for everything that is no picture and no video of a kind a highlight can have. */
export function mediaKindOf(file: Uint8Array): MediaKind | null {
  if (file.length < 12) return null;
  if (text(file, 0, 3) === '\xff\xd8\xff') return JPEG;
  if (text(file, 0, 8) === '\x89PNG\r\n\x1a\n') return PNG;
  if (text(file, 0, 4) === 'RIFF' && text(file, 8, 12) === 'WEBP') return WEBP;
  if (text(file, 0, 4) === '\x1aE\xdf\xa3') return WEBM;
  if (text(file, 4, 8) !== 'ftyp') return null;
  const brand = text(file, 8, 12);
  if (/^(hei|hev|mif|msf|avi)/.test(brand)) return HEIC;
  return brand.startsWith('qt') ? MOV : MP4;
}

/** An MP4 or MOV file is made of boxes: a size, a name of four letters, and what is in it, often boxes again. */
interface Box { type: string; start: number; body: number; end: number }
type Span = [from: number, to: number];

/** Far more than any video of a phone has. A file that was made to say more must not fill the memory. */
const MOST_BOXES = 10_000, MOST_CHUNKS = 1_000_000;

/** The boxes that fill the space exactly, or null when it is not made of boxes. */
function boxesIn(file: Uint8Array, from: number, to: number): Box[] | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const found: Box[] = [];
  for (let start = from; start < to;) {
    if (start + 8 > to || found.length === MOST_BOXES) return null;
    let size = view.getUint32(start), body = start + 8;
    if (size === 1) {
      if (start + 16 > to) return null;
      size = view.getUint32(start + 8) * 2 ** 32 + view.getUint32(start + 12);
      body = start + 16;
    } else if (size === 0) size = to - start; // the last one: up to the end
    if (start + size < body || start + size > to) return null;
    found.push({ type: text(file, start + 4, start + 8), start, body, end: start + size });
    start += size;
  }
  return found;
}
const boxesOf = (file: Uint8Array, box: Box | undefined) => (box ? boxesIn(file, box.body, box.end) : null);
const named = (boxes: Box[] | null, ...names: string[]) => boxes?.find((box) => names.includes(box.type));

/** Overwritten where it is, because a video finds its parts by their position. Players skip a box named `free`. */
function blank(file: Uint8Array, box: Box): void {
  file.set([0x66, 0x72, 0x65, 0x65], box.start + 4);
  file.fill(0, box.body, box.end);
}

/** Where the content of a track lies, or null when its tables do not add up. */
function contentOf(file: Uint8Array, media: Box[], mayBeAlike: boolean): Span[] | null {
  const tables = boxesOf(file, named(boxesOf(file, named(media, 'minf')), 'stbl'));
  const sizes = named(tables, 'stsz'), runs = named(tables, 'stsc'), chunks = named(tables, 'stco', 'co64');
  if (!sizes || !runs || !chunks) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const number = (table: Box, at: number) => (table.body + 4 * at + 4 <= table.end ? view.getUint32(table.body + 4 * at) : NaN);
  const allAlike = number(sizes, 1);
  if (allAlike && !mayBeAlike) return null;
  const found: Span[] = [];
  let sample = 0;
  for (let chunk = 0, run = 0; chunk < number(chunks, 1); chunk++) {
    while (run + 1 < number(runs, 1) && number(runs, 2 + 3 * (run + 1)) <= chunk + 1) run++;
    const from = chunks.type === 'stco' ? number(chunks, 2 + chunk)
      : number(chunks, 2 + 2 * chunk) * 2 ** 32 + number(chunks, 3 + 2 * chunk);
    const samples = number(runs, 3 + 3 * run);
    let to = from + allAlike * samples;
    if (allAlike) sample += samples;
    else for (let left = samples; left > 0 && to <= file.length; left--) to += number(sizes, 3 + sample++);
    if (!(to <= file.length) || chunk === MOST_CHUNKS) return null; // also when a table ends too early
    found.push([from, to]);
  }
  return sample === number(sizes, 2) ? found : null;
}

/** What a player needs of a track, box in box. Everything else goes, known or not. */
interface Needed { [type: string]: Needed | true }
const TRACK: Needed = {
  tkhd: true, tapt: true, edts: true, tref: true,
  mdia: { mdhd: true, hdlr: true, minf: {
    vmhd: true, smhd: true, hdlr: true, dinf: true,
    stbl: { stsd: true, stts: true, ctts: true, cslg: true, stsc: true, stsz: true, stco: true, co64: true, stss: true, stps: true, sdtp: true, sbgp: true, sgpd: true },
  } },
};
/** The same beside the head of a sample description, which says how picture or sound is packed. */
const PACKING = ['avcC', 'hvcC', 'pasp', 'colr', 'clap', 'btrt', 'fiel', 'mdcv', 'clli', 'esds', 'wave', 'chan', 'alac', 'dac3', 'dec3', 'dOps', 'dfLa', 'damr'];

/** Also blanks when it was recorded and the names that a program gave, in the boxes that stay. */
function keepOnly(file: Uint8Array, boxes: Box[] | null, needed: Needed): boolean {
  if (!boxes) return false;
  const seen = new Set<string>();
  for (const box of boxes) {
    const inner = seen.has(box.type) ? undefined : needed[box.type]; // only the first of two is read
    seen.add(box.type);
    if (!inner) blank(file, box);
    else if (inner !== true) { if (!keepOnly(file, boxesOf(file, box), inner)) return false; }
    else if (box.type === 'hdlr') file.fill(0, Math.min(box.body + 24, box.end), box.end);
    else if (box.type === 'tkhd' || box.type === 'mdhd') blankDates(file, box);
  }
  return true;
}
/** The day it was made and the day it was changed, each in 4 bytes, or in 8 in version 1. */
const blankDates = (file: Uint8Array, box: Box) => { file.fill(0, box.body + 4, Math.min(box.end, box.body + (file[box.body] === 1 ? 20 : 12))); };

/**
 * H.264 and H.265 lay a picture down in parts, and the start of each says what it is: a piece of the picture, what is
 * needed to read it, filler, or a note beside it. Some cameras note in every picture where they are.
 */
interface Parts { head: number; type(first: number): number; needed(type: number): boolean; notes: number[]; filler: number }
const H264: Parts = { head: 1, type: (first) => first & 31, needed: (type) => (type > 0 && type < 12 && type !== 6) || [13, 14, 15, 19, 20].includes(type), notes: [6], filler: 12 };
const H265: Parts = { head: 2, type: (first) => (first >> 1) & 63, needed: (type) => type < 10 || (type > 15 && type < 22) || (type > 31 && type < 38), notes: [39, 40], filler: 38 };
const PARTS: Record<string, Parts | undefined> = { avc1: H264, avc3: H264, hvc1: H265, hev1: H265 };

/** Overwrites it where it is, when it is a note or filler. False for a kind of part that nobody knows. */
function cleanPart(file: Uint8Array, [start, end]: Span, parts: Parts): boolean {
  const type = parts.type(file[start]), note = parts.notes.includes(type);
  if (start === end || parts.needed(type)) return true;
  let from = start + parts.head;
  if (note ? end - from < 3 : type !== parts.filler || from >= end) return false;
  file.fill(0xff, from, end);
  file[end - 1] = 0x80; // the end mark of every part
  if (!note) return true;
  // One note that says nothing: its kind (3 is filler), its size as a sum of bytes up to 255, and that many bytes.
  if ((end - from) % 256 === 2) { file.set([3, 0], from); from += 2; } // no size fits, so an empty one goes before it
  const room = end - from - 3, size = room - Math.floor(room / 256);
  file[from] = 3;
  file[from + 1 + Math.floor(size / 255)] = size % 255;
  return true;
}

/** The parts of a picture track, each behind its size. */
function cleanParts(file: Uint8Array, content: Span[], parts: Parts, sizeBytes: number): boolean {
  return content.every(([at, end]) => {
    while (at < end) {
      let size = 0;
      for (const last = at + sizeBytes; at < last; at++) size = size * 256 + (at < end ? file[at] : NaN);
      if (!(at + size <= end) || !cleanPart(file, [at, at + size], parts)) return false;
      at += size;
    }
    return true;
  });
}

/** The description of the samples. It has parts of its own, which every picture needs. */
function cleanDescription(file: Uint8Array, media: Box[], pictures: boolean): { parts?: Parts; sizeBytes: number } | null {
  const all = named(boxesOf(file, named(boxesOf(file, named(media, 'minf')), 'stbl')), 'stsd');
  const [entry, ...more] = (all && boxesIn(file, all.body + 8, all.end)) ?? [];
  if (!entry || more.length) return null;
  const parts = pictures ? PARTS[entry.type] : undefined;
  if (pictures && !parts) return { sizeBytes: 0 };
  // The head of sound has grown twice in QuickTime.
  const head = entry.body + (pictures ? 78 : [28, 44, 64][file[entry.body + 9]] ?? NaN);
  if (!(head <= entry.end)) return null;
  // QuickTime may end the list with four zeros.
  const packing = boxesIn(file, head, entry.end) ?? (text(file, entry.end - 4, entry.end) === '\0\0\0\0' ? boxesIn(file, head, entry.end - 4) : null);
  if (!packing) return null;
  for (const box of packing) if (!PACKING.includes(box.type)) blank(file, box);
  if (!parts) return { sizeBytes: 0 };
  file.fill(0, entry.body + 42, entry.body + 74); // the name of the program or the camera
  const config = named(packing, parts === H264 ? 'avcC' : 'hvcC');
  if (!config) return null;
  const sizeBytes = (file[config.body + (parts === H264 ? 4 : 21)] & 3) + 1;
  // Lists of parts, each part behind a size of two bytes: two lists in H.264, and any number in H.265.
  let at = config.body + (parts === H264 ? 5 : 23);
  for (let lists = parts === H264 ? 2 : file[config.body + 22]; lists > 0; lists--) {
    let count = file[at++];
    if (parts === H265) { count = file[at] * 256 + file[at + 1]; at += 2; }
    else if (lists === 2) count &= 31;
    for (; count > 0; count--) {
      const from = at + 2;
      at = from + file[at] * 256 + file[at + 1];
      if (!(at <= config.end) || !cleanPart(file, [from, at], parts)) return null;
    }
  }
  if (parts === H264) at += 4; // more about the colours
  if (at < config.end) file.fill(0, at, config.end);
  return { parts, sizeBytes };
}

/**
 * Leaves a video its picture and its sound and blanks everything else, because the rest can say where and when it was
 * recorded: notes of the camera beside the film and inside every picture, tracks with positions, names, dates, and
 * content that no track names. The server takes out the marks that it knows (lib/videoMetadata.ts there). Here it is
 * the other way round: what a player does not need goes, known or not. Not looked at is what is drawn and heard, and
 * how it is packed.
 *
 * False when that cannot be done for certain, as for WebM and for every picture but H.264 and H.265. Such a file must
 * not be passed on.
 */
export function keepPictureAndSound(file: Uint8Array): boolean {
  const all = boxesIn(file, 0, file.length);
  const movie = boxesOf(file, named(all, 'moov'));
  // `moof`: a video in pieces, which keeps its tables elsewhere.
  if (!all || !movie || named(all, 'moof') || all.filter((box) => box.type === 'moov').length > 1) return false;
  const quickTime = mediaKindOf(file) === MOV;
  const kept: Span[] = [];
  let pictures = 0;
  for (const box of movie) {
    if (box.type === 'mvhd') { blankDates(file, box); continue; }
    if (box.type !== 'trak') { blank(file, box); continue; }
    const track = boxesOf(file, box), media = boxesOf(file, named(track, 'mdia')), handler = named(media, 'hdlr');
    if (!track || !media || !handler) return false;
    const holds = text(file, handler.body + 8, handler.body + 12);
    if (holds !== 'vide' && holds !== 'soun') { blank(file, box); continue; }
    const description = cleanDescription(file, media, holds === 'vide');
    if (!description) return false;
    if (holds === 'vide' && !description.parts) { blank(file, box); continue; } // pictures of another kind can hold anything
    // QuickTime counts raw sound in a way of its own. Taken at its word, a part of the sound could go.
    const content = contentOf(file, media, holds === 'vide' || !quickTime);
    if (!content || !keepOnly(file, track, TRACK)) return false;
    if (description.parts) {
      if (!cleanParts(file, content, description.parts, description.sizeBytes)) return false;
      pictures++;
    }
    for (const span of content) kept.push(span);
  }
  if (!pictures) return false;
  kept.sort((one, other) => one[0] - other[0]);
  let next = 0;
  for (const box of all) {
    if (box.type === 'ftyp' || box.type === 'moov') continue;
    if (box.type !== 'mdat') { blank(file, box); continue; }
    let from = box.body;
    for (; next < kept.length && kept[next][0] < box.end; next++) {
      if (kept[next][0] > from) file.fill(0, from, kept[next][0]);
      from = Math.max(from, kept[next][1]);
    }
    if (from < box.end) file.fill(0, from, box.end);
  }
  return true;
}
