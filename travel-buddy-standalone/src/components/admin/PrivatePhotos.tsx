/**
 * Private photos and videos for an administrator: what came with a report or an appeal, or stands in what either is
 * about. They are loaded only when asked for: the address of a photo lives for a minute, that of a video for ten, and
 * every look is noted on the server. Nothing of them is kept on the device.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Eye, EyeOff, Play } from 'lucide-react-native';
import { Image } from 'expo-image';
import { ResizeMode, Video } from 'expo-av';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts';
import { brand } from '../../theme/brand.ts';
import { radius } from '../../theme/tokens.ts';
import type { OwnedApiContext } from '../../services/ownedApiRequest.ts';
import type { OpenedPage, ReportPhoto } from '../../services/reportsAdmin.ts';

export interface PrivatePhotosProps {
  id: string;
  /** Null: it has a page of its own, and only opening that tells how many photos and videos there are. */
  count: number | null;
  /** What they came with. A row can show those of a report and of what it is about, so every button says which. */
  of: 'report' | 'appeal' | 'appealed' | 'review' | 'content';
  /** What it is called, where that is not `of`: the review or post that an appeal is about. */
  noun?: string;
  load: (id: string, context: OwnedApiContext) => Promise<ReportPhoto[] | OpenedPage>;
}

const SENDER = { report: 'reporter', appeal: 'appellant', appealed: 'appellant', review: 'author', content: 'person who shows it' } as const;
const notShown = (state: Exclude<OpenedPage['media'][number]['state'], 'ok'>, what: string, sender: string): string => ({
  gone: `This ${what} no longer exists.`,
  unavailable: `This ${what} could not be read right now. Try again.`,
  not_opened: `This is not a ${what} the ${sender} uploaded, so it is not opened here.`,
  hidden: `This ${what} is not shown to others, so it stays closed here too.`,
})[state];

export function PrivatePhotos({ id, count, of, noun = of, load: read }: PrivatePhotosProps) {
  const [opened, setOpened] = useState<OpenedPage | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<number>>(new Set());
  // One at a time: a phone has no room to load every video of a long memory at once.
  const [playing, setPlaying] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  if (count !== null && count < 1) return null;

  const show = (next: OpenedPage | null) => { setOpened(next); setBroken(new Set()); setPlaying(null); };
  const load = async () => {
    if (running.current) return;
    const mine = running.current = new AbortController();
    setBusy(true);
    setFailed(false);
    show(null);
    const loaded = await read(id, { signal: mine.signal }).catch(() => null);
    if (mine.signal.aborted) return;
    running.current = null;
    setBusy(false);
    show(Array.isArray(loaded) ? { media: loaded.map((photo) => ({ ...photo, video: false })), more: false } : loaded);
    setFailed(!loaded);
  };
  const breaks = (i: number) => setBroken((was) => new Set(was).add(i));
  // Addresses that have run out take all of them, and they are asked for anew. A damaged file takes only itself.
  const lost = opened !== null && opened.media.some((one) => one.state === 'ok') && opened.media.every((one, i) => one.state !== 'ok' || broken.has(i));
  const media = lost ? null : opened?.media ?? null;

  const kinds = count === null ? 'photos and videos' : 'photos';
  const label = `${media ? 'Hide' : 'Show'} ${count === 1 ? 'photo' : count === null ? kinds : `${count} photos`} of this ${noun}`;
  const sender = count === null ? SENDER.content : SENDER[of];

  return (
    <View style={s.box}>
      {media?.map((one, i) => {
        const what = one.video ? 'video' : 'photo', same = media.filter((other) => other.video === one.video);
        const which = same.length === 1 ? `of this ${noun}` : `${same.indexOf(one) + 1} of ${same.length} of this ${noun}`;
        const shown = one.state !== 'ok' ? <Text style={s.note}>{notShown(one.state, what, sender)}</Text>
          : broken.has(i) || (one.video && !isLoadablePlaybackUri(one.url)) ? <Text style={s.note}>{`This ${what} could not be loaded. Hide and show them to try again.`}</Text>
          // The server signed this address for this look, so it is not hydrated, and it must not stay on the device.
          : !one.video ? <Image testID={`${of}-photo-${i}`} source={one.url} style={s.picture} contentFit="contain" cachePolicy="none"
              accessible accessibilityRole="image" accessibilityLabel={`Photo ${which}`} onError={() => breaks(i)} />
          : playing === i ? <OpenedVideo testID={`${of}-video-${i}`} url={one.url} name={`Video ${which}`} onError={() => breaks(i)} />
          : <Pressable style={press} onPress={() => setPlaying(i)} accessibilityRole="button" accessibilityLabel={`Play video ${which}`} testID={`${of}-play-${i}`}>
              <Play size={17} color={brand.ink} strokeWidth={2.4} />
              <Text style={s.buttonText}>{`Play video ${which}`}</Text>
            </Pressable>;
        return (
          <View key={one.state === 'ok' ? one.url : i} style={s.item}>
            {shown}
            {one.words ? <Text style={s.words} selectable>“{one.words}”</Text> : null}
          </View>
        );
      })}
      {media?.length === 0 ? <Text style={s.note}>{`There is no ${count === null ? 'photo or video' : 'photo'} to show.`}</Text> : null}
      {media && opened?.more ? <Text style={s.note}>{`There are more. Only ${media.length} are shown here.`}</Text> : null}
      {failed || lost ? <Text style={s.note} accessibilityRole="alert">{`The ${kinds} could not be loaded. Try again.`}</Text> : null}
      <Pressable
        style={press}
        disabled={busy}
        onPress={() => { if (media) show(null); else void load(); }}
        accessibilityRole="button"
        aria-busy={busy}
        accessibilityLabel={label}
        testID={`${of}-photos-${id}`}
      >
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <>
          {media ? <EyeOff size={17} color={brand.ink} strokeWidth={2.4} /> : <Eye size={17} color={brand.ink} strokeWidth={2.4} />}
          <Text style={s.buttonText}>{label}</Text>
        </>}
      </Pressable>
    </View>
  );
}

/** With the controls of the phone or the browser. It does not go on under another page. */
function OpenedVideo({ url, name, testID, onError }: { url: string; name: string; testID: string; onError: () => void }) {
  const player = useRef<Video>(null);
  useMediaSurfaceActivity(() => { void player.current?.pauseAsync().catch(() => {}); });
  return <Video ref={player} testID={testID} source={{ uri: url }} style={s.picture} resizeMode={ResizeMode.CONTAIN} shouldPlay useNativeControls
    accessibilityLabel={name} onError={onError} />;
}

const press = ({ pressed }: { pressed: boolean }) => [s.button, pressed && s.pressed];
const s = StyleSheet.create({
  box: { gap: 10, marginTop: 4 },
  item: { gap: 6 },
  picture: { width: '100%', height: 280, borderRadius: 18, backgroundColor: '#E2E3E8' },
  words: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink },
  note: { fontSize: 14, lineHeight: 20, fontWeight: '600', letterSpacing: -0.1, color: brand.ink },
  button: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 44, minWidth: 64, justifyContent: 'center', paddingHorizontal: 17, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: '#E2E3E8' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  buttonText: { flexShrink: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.25, color: brand.ink, fontWeight: '700' },
});
