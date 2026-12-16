import React, { useEffect, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { getTourPhoto } from '../../../services/rentABuddy.ts';
import { color, radius, space } from '../../../theme/tokens.ts';
import type { TourPhotoSource } from './types.ts';

export function LandmarkPhoto({ source, landmark }: { source: TourPhotoSource; landmark: string }) {
  return <Photo key={JSON.stringify(source)} source={source} landmark={landmark} />;
}

function Photo({ source, landmark }: { source: TourPhotoSource; landmark: string }) {
  const [state, setState] = useState<'loading' | 'error' | { uri: string }>('loading');
  const [attempt, setAttempt] = useState(0);
  const surface = source.surface, id = source.id;
  const photoId = source.surface === 'host' ? source.photoId : '';
  const revision = source.surface === 'host' ? 0 : source.revision;
  const index = source.surface === 'host' ? 0 : source.index;
  useEffect(() => {
    const controller = new AbortController();
    const locator: TourPhotoSource = surface === 'host' ? { surface, id, photoId } : { surface, id, revision, index };
    setState('loading');
    getTourPhoto(locator, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setState(result.ok && typeof result.data.dataUri === 'string' && result.data.dataUri.startsWith('data:image/jpeg;base64,') ? { uri: result.data.dataUri } : 'error');
    });
    return () => controller.abort();
  }, [surface, id, photoId, revision, index, attempt]);
  if (state === 'error') return <Pressable accessibilityRole="button" onPress={() => setAttempt(a => a + 1)} style={{ paddingVertical: space.sm }}>
    <Text style={{ color: color.deep }}>Photo unavailable · Retry</Text>
  </Pressable>;
  if (state === 'loading') return <View style={{ paddingVertical: space.sm }}><Text style={{ color: color.mute }}>Loading photo…</Text></View>;
  return <Image source={{ uri: state.uri }} resizeMode="contain" accessible accessibilityLabel={landmark ? `Photo of ${landmark}` : 'Landmark photo'}
    style={{ width: '100%', aspectRatio: 1.6, backgroundColor: color.paperRaised, borderRadius: radius.sm }} onError={() => setState('error')} />;
}
