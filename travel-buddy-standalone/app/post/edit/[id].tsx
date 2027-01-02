/**
 * Post edit screen — /post/edit/[id]
 *
 * Fixes the beta-audit P0 where PostCard's "Edit" action navigated to a
 * nonexistent route. Owners can edit the post's caption and visibility via
 * the existing updatePost service (content + visibility are the fields the
 * API contract supports; media editing is out of scope here).
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  ActivityIndicator, KeyboardAvoidingView, Platform, Alert,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Globe, Lock, Luggage, Play } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getPostById, updatePost, type PostRow, type PostVisibility } from '../../../src/services/posts';
import { useSession } from '../../../src/context/SessionContext';
import { avatar, layout } from '../../../src/theme/tokens';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { ArchiveHead } from '../../../src/components/ArchiveWall.tsx';
import { GLASS, MediaTile } from '../../../src/components/photoPage.tsx';
import { choice, FieldInput, sheet } from '../../../src/components/ui/formKit.tsx';
import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { postTileStill } from '../../../src/lib/media/videoPosterRef.ts'; import { errorCopy } from '../../../src/lib/errorCopy'; import { webState } from '../../../src/lib/spokenOnWeb'; import { useUnsavedGuard } from '../../../src/components/settings/SettingsUI.tsx';

const CONTENT_MAX = 2000;

const VISIBILITY_OPTIONS: { value: PostVisibility; label: string; Icon: React.ComponentType<any> }[] = [
  { value: 'public', label: 'Public', Icon: Globe },
  { value: 'trip_only', label: 'Trip only', Icon: Luggage },
  { value: 'private', label: 'Private', Icon: Lock },
];

export default function EditPostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  const insets = useSafeAreaInsets();

  const [post, setPost] = useState<PostRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [visibility, setVisibility] = useState<PostVisibility>('public');
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    const res = await getPostById(id);
    setLoading(false);
    if (!res.ok || !res.data) {
      setLoadError(errorCopy(res.message, 'Could not load this post.'));
      return;
    }
    setPost(res.data);
    setContent(res.data.content ?? '');
    setVisibility(res.data.visibility);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const isOwner = post != null && userId != null && post.authorId === userId;
  const dirty = post != null && (content !== (post.content ?? '') || visibility !== post.visibility);
  useUnsavedGuard(isOwner && dirty && !saved);
  useEffect(() => { if (saved) returnToPreviousScreen(id ? `/post/${id}` : '/'); }, [saved, id]); // once the question above is off

  const handleSave = useCallback(async () => {
    if (!post || saving) return;
    const trimmed = content.trim();
    if (!trimmed && !(post.media?.length || post.mediaUrls.length)) { // a photo or a video needs no words
      Alert.alert('Empty caption', 'Write something before saving, or go back to leave the post unchanged.');
      return;
    }
    setSaving(true);
    const res = await updatePost(post.id, { content: trimmed, visibility });
    setSaving(false);
    if (!res.ok) {
      Alert.alert('Could not save', errorCopy(res.message, 'Something went wrong. Please try again.'));
      return;
    }
    setSaved(true);
  }, [post, content, visibility, saving]);

  const still = post ? postTileStill(post) : null;
  const head = <ArchiveHead lead="Edit" accent="Post" backLabel="Back" onBack={() => returnToPreviousScreen(id ? `/post/${id}` : '/')} />;
  const idle = !isOwner || !dirty;

  return (
    <KeyboardAvoidingView
      style={[s.root, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {loading ? (
        <View style={s.body}>
          {head}
          <View style={s.waiting} accessible accessibilityLabel="Loading post" accessibilityState={{ busy: true }}>
            <ShimmerBox height={250} borderRadius={corner.card} /><ShimmerBox height={24} width="80%" borderRadius={8} /><ShimmerBox height={24} width="55%" borderRadius={8} />
          </View>
        </View>
      ) : loadError ? (
        <View style={s.body}>
          {head}
          <Text style={s.errTitle}>Could not load this post</Text>
          <Text style={s.errSub}>{loadError}</Text>
          <Pressable style={({ pressed }) => [sheet.main, s.retryBtn, pressed && choice.pressed]} onPress={load} accessibilityRole="button">
            <Text style={sheet.mainText}>Try again</Text>
          </Pressable>
        </View>
      ) : !post ? (
        <View style={s.body}>
          {head}
          <Text style={s.errTitle}>Post not found</Text>
          <Text style={s.errSub}>It may have been deleted.</Text>
        </View>
      ) : !isOwner ? (
        <View style={s.body}>
          {head}
          <Text style={s.errTitle}>Only the author can edit this post</Text>
        </View>
      ) : (
        <>
          <FormScrollView style={{ flex: 1 }} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
            {head}
            {still?.uri ? (
              <MediaTile uri={still.uri} shade="none" pixels={1000} alt="The media of this post" style={s.photo}>
                {still.isVideo ? <View style={s.video}><Play size={20} strokeWidth={2.4} color={brand.paper} fill={brand.paper} /></View> : null}
              </MediaTile>
            ) : null}
            <Text style={s.label}>Caption</Text>
            <View>
              <FieldInput
                style={s.input}
                value={content}
                onChangeText={setContent} editable={!saving}
                multiline
                maxLength={CONTENT_MAX}
                placeholder="Share your travel moment…" accessibilityLabel="Caption"
                textAlignVertical="top"
                autoFocus
              />
              <Text style={s.count}>{content.length}/{CONTENT_MAX}</Text>
            </View>

            <Text style={s.label}>Visibility</Text>
            <View style={choice.row}>
              {VISIBILITY_OPTIONS.map(({ value, label, Icon }) => {
                const on = visibility === value;
                return (
                  <Pressable
                    key={value}
                    style={({ pressed }) => [choice.chip, on && choice.on, pressed && choice.pressed]}
                    onPress={() => setVisibility(value)} disabled={saving}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }} {...webState({ selected: on })}
                    accessibilityLabel={`Visibility: ${label}`}
                  >
                    <Icon size={18} strokeWidth={2.3} color={on ? brand.paper : brand.ink} />
                    <Text style={[choice.text, on && choice.textOn]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={s.hint}>
              Photos and videos can't be changed after posting. To swap media, delete this post and create a new one.
            </Text>
          </FormScrollView>
          <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
            <Pressable
              onPress={handleSave}
              disabled={idle || saving}
              accessibilityRole="button"
              accessibilityLabel="Save changes" accessibilityState={{ busy: saving, disabled: idle || saving }}
              style={({ pressed }) => [sheet.main, idle && sheet.mainOff, pressed && choice.pressed]}
            >
              {saving
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={[sheet.mainText, idle && sheet.mainTextOff]}>Save</Text>}
            </Pressable>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20 } as const;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  body: { ...COLUMN, paddingBottom: 28, gap: 14 },
  footer: { ...COLUMN, paddingTop: 10, backgroundColor: brand.paper },
  waiting: { gap: 14, paddingTop: 12 },
  errTitle: { ...voice.section, color: brand.ink, marginTop: 18 },
  errSub: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  retryBtn: { alignSelf: 'flex-start', marginTop: 8 },

  photo: { height: 260, borderRadius: corner.card, marginTop: 12 },
  video: { position: 'absolute', left: 14, bottom: 14, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS },
  label: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink, marginTop: 14 },
  // Written on the page itself, as large as it is read on the post.
  input: { backgroundColor: brand.paper, borderWidth: 0, borderRadius: 0, borderBottomWidth: 2, borderColor: brand.ink, paddingHorizontal: 0, paddingTop: 4, paddingBottom: 14, minHeight: 116, fontSize: 21, lineHeight: 28, fontWeight: '600', letterSpacing: -0.5 },
  count: { fontSize: 14, lineHeight: 19, color: brand.secondary, textAlign: 'right', marginTop: 6, fontVariant: ['tabular-nums'] },
  hint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 8 },
});
