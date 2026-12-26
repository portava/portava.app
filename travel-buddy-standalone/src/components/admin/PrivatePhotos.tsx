/**
 * Private photos that came with a report or an appeal, or stand in a reported review, for an administrator. They are
 * loaded only when asked for: their address lives for a minute, and every look is noted on the server. Nothing of them is
 * kept on the device.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { OwnedApiContext } from '../../services/ownedApiRequest.ts';
import type { ReportPhoto } from '../../services/reportsAdmin.ts';

export interface PrivatePhotosProps {
  id: string;
  /** Null: only opening them tells how many there are. */
  count: number | null;
  /** What they came with. A row can show those of a report and of the review it is about, so every button says which. */
  of: 'report' | 'appeal' | 'appealed' | 'review';
  /** What it is called, where that is not `of`: the review or post that an appeal is about. */
  noun?: string;
  load: (id: string, context: OwnedApiContext) => Promise<ReportPhoto[]>;
}

const SENDER = { report: 'reporter', appeal: 'appellant', appealed: 'appellant', review: 'author' } as const;
const notShown = (state: Exclude<ReportPhoto['state'], 'ok'>, of: PrivatePhotosProps['of']): string => ({
  gone: 'This photo no longer exists.',
  unavailable: 'This photo could not be read right now. Try again.',
  not_opened: `This is not a photo the ${SENDER[of]} uploaded, so it is not opened here.`,
})[state];
const FAILED = 'The photos could not be loaded. Try again.';

export function PrivatePhotos({ id, count, of, noun = of, load: read }: PrivatePhotosProps) {
  const [photos, setPhotos] = useState<ReportPhoto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  if (count !== null && count < 1) return null;

  const load = async () => {
    if (running.current) return;
    const mine = running.current = new AbortController();
    setBusy(true);
    setFailed(false);
    const loaded = await read(id, { signal: mine.signal }).catch(() => null);
    if (mine.signal.aborted) return;
    running.current = null;
    setBusy(false);
    setPhotos(loaded);
    setFailed(!loaded);
  };
  const label = `${photos ? 'Hide' : 'Show'} ${count === 1 ? 'photo' : count === null ? 'photos' : `${count} photos`} of this ${noun}`;

  return (
    <View style={s.box}>
      {photos?.map((photo, i) => {
        const name = photos.length === 1 ? `Photo of this ${noun}` : `Photo ${i + 1} of ${photos.length} of this ${noun}`;
        return photo.state === 'ok'
          // The server signed this address for this look, so it is not hydrated, and it must not stay on the device.
          ? <Image key={photo.url} testID={`${of}-photo-${i}`} source={photo.url} style={s.picture} contentFit="contain" cachePolicy="none"
              accessible accessibilityRole="image" accessibilityLabel={name} onError={() => { setPhotos(null); setFailed(true); }} />
          : <Text key={i} style={s.note}>{notShown(photo.state, of)}</Text>;
      })}
      {photos?.length === 0 ? <Text style={s.note}>There is no photo to show.</Text> : null}
      {failed ? <Text style={s.note} accessibilityRole="alert">{FAILED}</Text> : null}
      <Pressable
        style={s.button}
        disabled={busy}
        onPress={() => { if (photos) setPhotos(null); else void load(); }}
        accessibilityRole="button"
        aria-busy={busy}
        accessibilityLabel={label}
        testID={`${of}-photos-${id}`}
      >
        {busy ? <ActivityIndicator size="small" color="#1D4ED8" /> : <Text style={s.buttonText}>{label}</Text>}
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  box: { gap: 8, marginTop: 6 },
  picture: { width: '100%', height: 280, borderRadius: 8, backgroundColor: '#F3F4F6' },
  note: { fontSize: 13, color: '#92400E' },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: '#BFDBFE' },
  buttonText: { fontSize: 14, color: '#1D4ED8', fontWeight: '600' },
});
