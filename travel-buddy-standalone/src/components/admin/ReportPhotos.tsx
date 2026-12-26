/**
 * The photos of a report, for a moderator. They are loaded only when asked for: they are private, their address lives
 * for a minute, and every look is noted on the server. Nothing of them is kept on the device.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { fetchReportPhotos, type ReportPhoto } from '../../services/reportsAdmin.ts';

const NOT_SHOWN: Record<Exclude<ReportPhoto['state'], 'ok'>, string> = {
  gone: 'This photo no longer exists.',
  unavailable: 'This photo could not be read right now. Try again.',
  not_opened: 'This is not a photo the reporter uploaded, so it is not opened here.',
};
const FAILED = 'The photos could not be loaded. Try again.';

export function ReportPhotos({ reportId, count }: { reportId: string; count: number }) {
  const [photos, setPhotos] = useState<ReportPhoto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  if (count < 1) return null;

  const load = async () => {
    if (running.current) return;
    const mine = running.current = new AbortController();
    setBusy(true);
    setFailed(false);
    const loaded = await fetchReportPhotos(reportId, { signal: mine.signal }).catch(() => null);
    if (mine.signal.aborted) return;
    running.current = null;
    setBusy(false);
    setPhotos(loaded);
    setFailed(!loaded);
  };
  const what = count === 1 ? 'photo' : `${count} photos`;

  return (
    <View style={s.box}>
      {photos?.map((photo, i) => {
        const name = photos.length === 1 ? 'Photo of this report' : `Photo ${i + 1} of ${photos.length} of this report`;
        return photo.state === 'ok'
          // The server signed this address for this look, so it is not hydrated, and it must not stay on the device.
          ? <Image key={photo.url} testID={`report-photo-${i}`} source={photo.url} style={s.picture} contentFit="contain" cachePolicy="none"
              accessible accessibilityRole="image" accessibilityLabel={name} onError={() => { setPhotos(null); setFailed(true); }} />
          : <Text key={i} style={s.note}>{NOT_SHOWN[photo.state]}</Text>;
      })}
      {failed ? <Text style={s.note} accessibilityRole="alert">{FAILED}</Text> : null}
      <Pressable
        style={s.button}
        disabled={busy}
        onPress={() => { if (photos) setPhotos(null); else void load(); }}
        accessibilityRole="button"
        aria-busy={busy}
        accessibilityLabel={photos ? `Hide ${what}` : `Show ${what} of this report`}
        testID={`report-photos-${reportId}`}
      >
        {busy ? <ActivityIndicator size="small" color="#1D4ED8" /> : <Text style={s.buttonText}>{photos ? `Hide ${what}` : `Show ${what}`}</Text>}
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
