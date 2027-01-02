import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { album } from './albumLook.ts';
import { getMemoryNarrative } from '../../services/memoryNarrative.ts';
import type { MemoryOwnerRequest } from '../../services/memoryOwnerRequest.ts';

export function MemoryNarrativeDraft({ request, disabled, onUse }: {
  request: MemoryOwnerRequest;
  disabled: boolean;
  onUse: (summary: string) => void;
}) {
  const active = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = () => { active.current?.abort(); active.current = null; };
    request.signal.addEventListener('abort', abort);
    return () => { abort(); request.signal.removeEventListener('abort', abort); };
  }, [request]);

  const cancel = () => {
    active.current?.abort(); active.current = null;
    setLoading(false); setSummary(null); setFailed(false);
  };

  const preview = async () => {
    if (disabled || active.current || request.signal.aborted || !request.isCurrent()) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setSummary(null); setFailed(false);
    const current = () => active.current === controller && !controller.signal.aborted
      && !request.signal.aborted && request.isCurrent();
    const result = await getMemoryNarrative({ ...request, signal: controller.signal, isCurrent: current });
    if (!current()) return;
    active.current = null;
    setLoading(false);
    if (result.ok) setSummary(result.summary);
    else setFailed(true);
  };

  return (
    <View style={album.panel}>
      <Text style={album.strong}>Draft from saved details</Text>
      <Text style={album.quiet}>A template-based draft, not AI. Review it for accuracy. It uses saved details, not unsaved edits.</Text>
      <Text style={album.quiet}>Use draft replaces your caption here. You can edit it before choosing Save. Nothing is saved automatically.</Text>
      {!loading && summary === null && (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => { void preview(); }} style={({ pressed }) => [album.button, album.own, album.paper, disabled && album.off, pressed && album.pressed]}>
          <Text style={album.buttonText}>Preview draft</Text>
        </Pressable>
      )}
      {loading && <ActivityIndicator accessible color={brand.ink} style={styles.loading} accessibilityLabel="Loading draft" />}
      {failed && <Text style={album.quiet} accessibilityRole="alert">Could not load a draft. Your caption has not changed.</Text>}
      {summary !== null && <Text style={styles.preview}>{summary}</Text>}
      {summary !== null && summary.length > 2000 && (
        <Text style={album.quiet}>This draft is too long for a caption. Keep editing your caption instead.</Text>
      )}
      {summary !== null && summary.length <= 2000 && (
        <Pressable accessibilityRole="button" disabled={disabled} style={({ pressed }) => [album.button, album.own, album.ink, disabled && album.off, pressed && album.pressed]} onPress={() => {
          if (!request.signal.aborted && request.isCurrent()) { onUse(summary); cancel(); }
        }}>
          <Text style={[album.buttonText, album.onInk]}>Use draft</Text>
        </Pressable>
      )}
      {(loading || summary !== null) && (
        <Pressable accessibilityRole="button" onPress={cancel} style={({ pressed }) => [album.button, album.own, album.paper, pressed && album.pressed]}>
          <Text style={album.buttonText}>Cancel preview</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { alignSelf: 'flex-start', marginVertical: 8 },
  preview: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: brand.ink, backgroundColor: brand.paper, padding: 18, borderRadius: 20 },
});
