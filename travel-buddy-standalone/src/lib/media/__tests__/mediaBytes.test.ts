/**
 * What leaves the app in a video: its picture and its sound. What the server blanks by name (`©xyz`, `loci`, the Apple
 * key) is only a part of what can say where a video was recorded.
 *
 * Run: node --import tsx/esm --test src/lib/media/__tests__/mediaBytes.test.ts
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepPictureAndSound, mediaKindOf } from '../mediaBytes.ts';
import { AVC, box, hevc, latin1, MADE, part, PICTURES, PLACE, track, u32, video, type Beside, type Format } from './handMadeVideo.ts';

const says = (file: Uint8Array) => Buffer.from(file).toString('latin1');
const APPLE = box('meta', box('hdlr', u32(0, 0), latin1('mdta'), u32(0, 0, 0)), box('keys', latin1('mdtacom.apple.quicktime.location.ISO6709')), box('ilst', latin1(PLACE)));
const XMP = latin1(`<x:xmpmeta><exif:GPSLatitude>48,51.4620N</exif:GPSLatitude>${PLACE}</x:xmpmeta>`);

describe('what a file is', () => {
  const pad = (start: string) => new Uint8Array(latin1(start.padEnd(40, '\0')));
  const kinds: Array<[string, string, string]> = [
    ['\xff\xd8\xff\xe0', 'image/jpeg', 'jpg'], ['\x89PNG\r\n\x1a\n', 'image/png', 'png'], ['RIFF\0\0\0\0WEBPVP8 ', 'image/webp', 'webp'],
    ['\0\0\0\x18ftypheic', 'image/heic', 'heic'], ['\0\0\0\x18ftypmif1', 'image/heic', 'heic'], ['\0\0\0\x18ftypisom', 'video/mp4', 'mp4'],
    ['\0\0\0\x18ftypmp42', 'video/mp4', 'mp4'], ['\0\0\0\x14ftypqt  ', 'video/quicktime', 'mov'], ['\x1aE\xdf\xa3', 'video/webm', 'webm'],
  ];
  for (const [start, mimeType, ending] of kinds) {
    it(`${mimeType} by its first bytes (${JSON.stringify(start)})`, () => {
      const kind = mediaKindOf(pad(start));
      assert.deepEqual([kind?.mimeType, kind?.ending, kind?.video], [mimeType, ending, mimeType.startsWith('video')]);
    });
  }
  it('nothing for an answer that is no picture and no video', () => {
    for (const start of ['{"error":"forbidden","message":"Not authorized for this media"}', '<!DOCTYPE html><html><body>Sign in</body></html>',
      'Bad Gateway', '', '\xff\xd8\xff', 'RIFF\0\0\0\0WAVEfmt ', 'GIF89a', '%PDF-1.7']) {
      assert.equal(mediaKindOf(new Uint8Array(latin1(start))), null, start);
    }
  });
});

describe('a video that leaves the app', () => {
  const cases: Array<[string, Parameters<typeof video>[0]]> = [
    ['a track of the camera with positions', {}],
    ['the same in an iPhone recording with long positions', { brand: 'qt  ', long: true, before: [box('wide')] }],
    ['a text track with positions', { data: 'text' }], ['the telemetry of an action camera', { data: 'gpmd' }],
    ['positions between the pictures that no track names, as of a car camera', { data: null }],
    ['positions behind the last picture', { data: null, tail: `gps ${PLACE}` }],
    ['positions in a content of their own, which no track names', { data: null, after: [box('mdat', latin1(PLACE))] }],
    ['a track with positions whose tables make no sense', { tables: () => track('mebx', [{ at: 90_000, samples: [18] }]) }],
    ['the marks that the server knows', { movie: [box('udta', box('\xa9xyz', latin1(PLACE)), box('loci', latin1(PLACE))), APPLE] }],
    ['notes of a program beside the film', { before: [box('uuid', XMP)], movie: [box('udta', box('XMP_', XMP)), box('uuid', XMP)] }],
    ['remains of an older version in unused space', { before: [box('free', latin1(PLACE)), box('skip', APPLE)] }],
    ['a box that nobody has heard of', { before: [box('sefd', latin1(PLACE))], movie: [box('smta', latin1(PLACE))] }],
    ...(['trak', 'mdia', 'minf', 'stbl', 'entry'] satisfies Array<keyof Beside>).flatMap((depth) => ['uuid', 'udta', 'meta', 'gps '].map((name) =>
      [`"${name}" inside ${depth}`, { notes: [], data: null, beside: { [depth]: [box(name, latin1(PLACE))] } }] as (typeof cases)[number])),
    ['a second box of a kind that is needed once', { notes: [], data: null, beside: { stbl: [box('stts', u32(0, 0)), box('stts', latin1(PLACE))] } }],
    ['a note inside a picture', { noted: part(`\x05\x12${PLACE}\x80`, [6]) }],
    ['a note behind a size of two bytes', { format: ['avc1', Buffer.from(AVC).fill(0xfd, 12, 13)], noted: Buffer.concat([Buffer.from([0, 22, 6, 5, 18]), latin1(PLACE), Buffer.from([0x80])]) }],
    ['a description that ends with four zeros, as in QuickTime', { brand: 'qt  ', notes: [], data: null, format: ['avc1', Buffer.concat([box('uuid', latin1(PLACE)), AVC, u32(0)])] }],
    ['more behind the parts of a description', { notes: [], data: null, format: ['avc1', box('avcC', AVC.subarray(8), u32(0), latin1(PLACE))] }],
    ['a cover in a picture track of its own', { tables: (at) => track('vide', [{ at, samples: [26] }], { format: ['jpeg', box('uuid', latin1(PLACE))] }) }],
  ];
  for (const [name, change] of cases) {
    it(`says nothing about the place: ${name}`, () => {
      const { file, at } = video(change);
      assert.match(says(file), /48/); // CONTROL: the place is in it
      const out = new Uint8Array(file);
      assert.equal(keepPictureAndSound(out), true);
      assert.doesNotMatch(says(out), /48[.,]|002\.2950|GPS|location|"at"/);
      // Picture and sound are where they were, and so is everything that points at them.
      assert.equal(out.length, file.length);
      const left = says(out);
      assert.deepEqual([left.slice(at[0], at[1]), left.slice(at[2], at[3]), left.slice(at[5] - PICTURES[1].length, at[5])], [says(PICTURES[0]), 'SOUND-1|', says(PICTURES[1])]);
      for (const name of ['mvhd', 'tkhd', 'edts', 'mdhd', 'stsd', 'stsz', 'stsc', change?.long ? 'co64' : 'stco']) assert.ok(left.includes(name), name);
      assert.deepEqual(left.match(/vide|soun|mebx|text|gpmd/g), ['vide', 'soun']);
    });
  }

  it('does not say when it was recorded, nor the names that a program gave', () => {
    for (const long of [false, true]) {
      const { file } = video({ long, notes: [] });
      const out = new Uint8Array(file);
      assert.equal(keepPictureAndSound(out), true);
      const made = u32(MADE).toString('latin1');
      assert.deepEqual([says(file).split(made).length - 1, says(out).split(made).length - 1], [14, 0]); // two in the film, four in each of three tracks
      assert.match(says(file), /Camera of Ana[^]*Track of Ana/);
      assert.doesNotMatch(says(out), / of Ana/);
    }
  });

  // Tesla's cars and some phones write into the pictures themselves, in a kind of part that is made for notes (SEI).
  describe('a note inside a picture', () => {
    /** Reads such a part as a player does: its messages, each with a kind, a size and a body, and then the end mark. */
    const messages = (bytes: Buffer) => {
      const found: Array<[number, number]> = [];
      let at = 0;
      const number = () => { let sum = 0; while (bytes[at] === 255) sum += bytes[at++]; return sum + bytes[at++]; };
      while (at < bytes.length - 1) { const kind = number(), size = number(); found.push([kind, size]); at += size; }
      assert.deepEqual([at, bytes[at]], [bytes.length - 1, 0x80]);
      return found;
    };
    for (const [name, kind, format] of [['H.264', [6], undefined], ['H.265', [39 << 1, 1], ['hvc1', hevc('\x40\x01VPS')]], ['H.265, behind the picture', [40 << 1, 1], ['hev1', hevc()]]] as Array<[string, number[], Format | undefined]>) {
      it(`says nothing any more and is still one that a player can read: ${name}`, () => {
        for (let size = 3; size < 1100; size++) {
          const note = Buffer.alloc(size, `${PLACE} `);
          const { file, at } = video({ format, noted: part(note, kind) });
          const out = new Uint8Array(file);
          assert.equal(keepPictureAndSound(out), true, `${size}`);
          const cleaned = Buffer.from(out).subarray(at[4], at[4] + 4 + kind.length + size);
          assert.deepEqual([...cleaned.subarray(0, 4 + kind.length)], [...u32(kind.length + size), ...kind]);
          assert.ok(messages(cleaned.subarray(4 + kind.length)).every(([what]) => what === 3), `${size}`);
          assert.deepEqual([cleaned.includes('48'), says(out).slice(at[4] + cleaned.length, at[5])], [false, says(PICTURES[1])]);
        }
      });
    }
    it('also one that stands in the description of the pictures, and one that calls itself filler', () => {
      const cases = [{ format: ['hvc1', hevc('\x40\x01VPS', `\x4e\x01\x05\x12${PLACE}\x80`)] as Format }, { noted: part(PLACE, [12]) }, { format: ['hev1', hevc()] as Format, noted: part(PLACE, [38 << 1, 1]) }];
      for (const change of cases) {
        const { file } = video({ ...change, data: null, notes: [] });
        const out = new Uint8Array(file);
        assert.equal(keepPictureAndSound(out), true);
        assert.doesNotMatch(says(out), /48\./);
      }
    });
  });

  it('a recording that holds nothing else stays as it is, byte for byte', () => {
    const { file } = video({ data: null, notes: [] });
    const first = Buffer.from(file);
    assert.equal(keepPictureAndSound(first), true);
    const second = Buffer.from(first);
    assert.equal(keepPictureAndSound(second), true);
    assert.deepEqual(second, first);
    // Only the content that no track names has gone, and after it the dates and names.
    const changed = [...file.keys()].filter((i) => file[i] !== first[i]).map((i) => String.fromCharCode(file[i])).join('');
    const made = (times: number) => says(u32(...Array(times).fill(MADE)));
    assert.equal(changed, `{"at":"${PLACE}"}{"at":"none yet"}{"at":"${PLACE}"}${made(6)}Track of AnaCamera of Ana${made(4)}Track of Ana`);
  });

  it('is not passed on when it cannot be cleaned for certain', () => {
    const { file, at } = video();
    const moov = says(file).indexOf('moov') - 4;
    const wrong = (change: (bytes: Buffer) => void) => { const copy = Buffer.from(file); change(copy); return copy; };
    /** One number in a table of the picture track, which comes first. */
    const tables = (table: string, number: number, value: number) => wrong((copy) => copy.writeUInt32BE(value, copy.indexOf(table) + 4 + 4 * number));
    const refused: Array<[string, Buffer]> = [
      ['a box with a wrong size before the tables', video({ before: [Buffer.concat([u32(5000), latin1('junk'), latin1(PLACE)])] }).file],
      ['a box that is smaller than its own head', wrong((copy) => copy.writeUInt32BE(4, moov))],
      ['something at the end that is no box, as some cameras write it', Buffer.concat([file, latin1(`GPS ${PLACE}`)])],
      ['a file that broke off', file.subarray(0, file.length - 20)], ['no tables', file.subarray(0, moov)],
      ['a video in pieces', Buffer.concat([file, box('moof', box('mfhd', u32(0, 1)))])], ['two sets of tables', Buffer.concat([file, file.subarray(moov)])],
      ['a picture track with too few sizes', tables('stsz', 2, 900)], ['one with more places than its table has', tables('stco', 1, 900)],
      ['one that points behind the end', tables('stco', 2, 900_000)], ['one with a sample of a wrong size', tables('stsz', 3, 900_000)],
      ['one that is no track', wrong((copy) => copy.write('junk', copy.indexOf('mdia')))], ['a sound track that is none', wrong((copy) => copy.write('junk', copy.lastIndexOf('mdia')))],
      ['raw sound in a QuickTime file, which counts it differently', video({ brand: 'qt  ', sound: 1 }).file],
      ['sound without a picture', Buffer.concat([file.subarray(0, moov), box('moov', box('mvhd', u32(0, 1000)), track('soun', [{ at: at[2], samples: [8] }]))])],
      ['a picture with a part of a kind that nobody knows', video({ noted: part(PLACE, [24]) }).file], ['the same in H.265', video({ format: ['hvc1', hevc()], noted: part(PLACE, [48 << 1, 1]) }).file],
      ['a picture with a note that is none', video({ noted: part('\x80', [6]) }).file], ['one whose parts are larger than it is', wrong((copy) => copy.writeUInt32BE(900, at[4]))],
      ['one with more behind its parts', video({ noted: latin1('\0\0') }).file], ['a description with a part of a kind that nobody knows', video({ format: ['hvc1', hevc(`\x60\x01${PLACE}`)] }).file],
      ['a description whose parts are larger than it is', wrong((copy) => copy.writeUInt16BE(900, copy.indexOf('avcC') + 10))], ['one without them', video({ format: ['avc1', box('hvcC', u32(0))] }).file],
      ['two descriptions', (() => { const one = box('avc1', Buffer.alloc(78), AVC), copy = video({ beside: { entry: [one] } }).file, at = copy.indexOf('avc1') - 4; copy.writeUInt32BE(copy.readUInt32BE(at) - one.length, at); return copy; })()],
      ...['jpeg', 'mjpa', 'mp4v', 'av01', 'vp09', 's263', 'dvh1'].map((name): [string, Buffer] => [`pictures of another kind (${name}), which can hold anything`, video({ format: [name, AVC] }).file]),
      ['WebM', latin1('\x1aE\xdf\xa3\x9fB\x86\x81\x01B\xf7\x81\x01webm LOCATION +48.8577+002.2950/')],
    ];
    for (const [name, bytes] of refused) assert.equal(keepPictureAndSound(new Uint8Array(bytes)), false, name);
  });

  it('the description of sound has a longer head in QuickTime, and is cleaned behind it', () => {
    const out = (version: number, length: number) => {
      const head = Buffer.alloc(length);
      head[9] = version;
      const bytes = new Uint8Array(video({ brand: 'qt  ', notes: [], data: null, movie: [track('soun', [], { format: ['mp4a', Buffer.concat([box('uuid', latin1(PLACE)), box('chan', latin1('stereo'))]), head] })] }).file);
      return keepPictureAndSound(bytes) && says(bytes);
    };
    for (const [version, length] of [[0, 28], [1, 44], [2, 64]]) assert.match(String(out(version, length)), /^[^+]*stereo[^+]*$/, `${version}`);
    assert.deepEqual([out(3, 64), out(1, 28)], [false, false]);
  });

  it('sound of samples that are all alike is counted by their common size', () => {
    const { file, at } = video({ sound: 2 });
    const out = new Uint8Array(file);
    assert.equal(keepPictureAndSound(out), true);
    assert.equal(says(out).slice(at[1], at[4]), '\0'.repeat(at[2] - at[1]) + 'SOUND-1|' + '\0'.repeat(at[4] - at[3]));
  });

  it('a file that was made to be endless is refused at once', () => {
    const samples = video({ sound: 1 }).file;
    samples.writeUInt32BE(0xffffffff, samples.lastIndexOf('stsc') + 16);
    const boxes = Buffer.concat([video().file, Buffer.alloc(8 * 2_000_000, box('free'))]);
    const places = Buffer.alloc(4 * 1_200_000);
    places.writeUInt32BE(1_100_000, 4);
    const chunks = Buffer.concat([box('ftyp', latin1('isom'), u32(512)), box('moov', box('trak', box('mdia', box('hdlr', u32(0, 0), latin1('vide')),
      box('minf', box('stbl', box('stsz', u32(0, 0, 0)), box('stsc', u32(0, 1, 1, 0, 1)), box('stco', places))))))]);
    for (const file of [samples, boxes, chunks]) {
      const started = performance.now();
      assert.equal(keepPictureAndSound(new Uint8Array(file)), false);
      assert.ok(performance.now() - started < 5000);
    }
  });

  it('works on a part of a larger memory block, as fetch can hand it over', () => {
    const { file } = video();
    const block = new Uint8Array(file.length + 14);
    block.set(file, 7);
    const view = block.subarray(7, 7 + file.length);
    assert.equal(keepPictureAndSound(view), true);
    assert.doesNotMatch(says(block), /48\./);
  });
});
