/**
 * StoryComposer — modal story creation flow.
 *
 * Lets the user:
 *   - Pick a photo/video from the library (or camera)
 *   - Add a caption (max 1000 chars)
 *   - Choose privacy (public / friends only / close friends / trip crew / circle / custom)
 *   - Link a trip (optional)
 *   - Toggle "hide viewer list"
 *   - Post — uploads media to Supabase Storage, then calls POST /api/stories
 */
import { prepareStoryCheck, storyForeground, type StoryCheck } from '../services/media/storyForeground.ts';
import { readRecordingStamp, retryUploadedStoryStamp } from '../features/capture-stamps/recordingStamp.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { useRecordingStampDraft } from '../features/capture-stamps/useRecordingStampDraft.ts';
import { RecordingStampOption } from '../features/capture-stamps/RecordingStamp.tsx';
import { uploadMedia } from '../services/media.ts';
import { SharedVideoPlayer } from './ui/SharedVideoPlayer.tsx';
import React, { useState, useRef, useEffect } from 'react';
import {
  View, Text, Pressable, StyleSheet, TextInput,
  Image, Alert, ActivityIndicator, ScrollView,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { X, ChevronDown, Lock, Users, Globe, Heart, UserCheck } from 'lucide-react-native';
import { useMediaComposer } from '../hooks/useMediaComposer.ts';
import { MediaPickerButton } from './ui/MediaPickerButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, avatar, icon, aspect, dot} from '../theme/tokens.ts';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import type { StoryVisibility } from '../services/stories.ts';
import { listMyTrips, type TripRow } from '../services/trips.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { cancelStoryPublication, confirmStoryPublication, createStory, uploadStoryMedia, type CreateStoryInput, type Story } from '../services/stories.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
import {
  fetchStoryRetentionPolicy,
  composerRetentionLine,
  retentionUnavailableLine,
  type StoryRetentionResult,
} from '../services/storyRetentionPolicy.ts';
import { SmallButton } from './ui/SmallButton.tsx';

interface Props {
  visible: boolean;
  onClose: () => void;
  onPosted?: () => void;
  onCheckLater?: () => void;
  defaultTripId?: string | null;
}

const VISIBILITY_OPTIONS: Array<{ value: StoryVisibility; label: string; sub: string; Icon: any }> = [
  { value: 'public',        label: 'Public',        sub: 'Anyone can see this story',           Icon: Globe },
  { value: 'friends_only',  label: 'Friends',        sub: 'Mutual follows only',                  Icon: Users },
  { value: 'close_friends', label: 'Close Friends',  sub: 'Only your Trusted Crew list',          Icon: Heart },
  { value: 'trip_crew',     label: 'Trip Crew',      sub: 'Members of the linked trip',           Icon: UserCheck },
  { value: 'circle_only',   label: 'Circle',         sub: 'Your circle members only',             Icon: Lock },
];

export function StoryComposer(props: Props) {
  const scope = usePrivateSurfaceKey();
  return props.visible ? <StoryDraft key={JSON.stringify([scope, props.defaultTripId])} {...props} /> : null;
}
type StoryJournal = NonNullable<ReturnType<typeof storyForeground>>;

/** A token refresh that fails offline retires the request handle, not the login.
 * Take a new handle for the next attempt, only for the same account and login.
 * Work already in flight keeps the handle it started with. */
function storyAccess(trip: string | null) {
  const open = (owner: MessagingOwnerRequest) => ({ owner, journal: storyForeground(owner, trip) });
  const first = captureMessagingOwnerRequest();
  let held = first && open(first);
  return () => {
    if (held && !held.owner.isCurrent()) {
      const next = captureMessagingOwnerRequest();
      if (next?.isCurrent() && next.ownerId === held.owner.ownerId && next.sessionId === held.owner.sessionId) held = open(next);
    }
    return held;
  };
}

function StoryDraft({ visible, onClose, onPosted, onCheckLater, defaultTripId }: Props) {
  const stamp = useRecordingStampDraft();
  const [access] = useState(() => storyAccess(defaultTripId ?? null));
  const mounted = useRef(false);
  React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [pending, setPending] = useState<StoryCheck | null>(null);
  const [restore, setRestore] = useState<'reading' | 'failed' | 'saved' | 'editor'>('reading');
  const [notice, setNotice] = useState('');
  const [retryStamp, setRetryStamp] = useState(false);
  const readProgress = React.useCallback(async () => {
    const journal = access()?.journal;
    if (!journal) { setRestore('failed'); return; }
    setRestore('reading');
    try {
      const item = await journal.load();
      if (!mounted.current || !journal.owner.isCurrent()) return;
      setPending(item);
      setNotice('');
      setRetryStamp(false);
      setRestore(item ? 'saved' : 'editor');
    } catch {
      if (mounted.current) setRestore('failed');
    }
  }, [access]);
  useEffect(() => { void readProgress(); }, [readProgress]);
  const insets = useSafeAreaInsets();
  const [mediaUri, setMediaUri] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<string>('image/jpeg');
  const [caption, setCaption] = useState('');
  const [visibility, setVisibility] = useState<StoryVisibility>('public');
  const [hideViewerList, setHideViewerList] = useState(false);
  const [crewTrip, setCrewTrip] = useState<Pick<TripRow, 'id' | 'title' | 'startDate'> | null>(null);
  const tripId = crewTrip?.id ?? defaultTripId ?? null;
  const [trips, setTrips] = useState<TripRow[] | 'loading' | 'failed' | null>(null);
  const tripRead = useRef(0);
  const [posting, setPosting] = useState(false);
  const postLockRef = useRef(false);
  const locked = !!pending || !!stamp.pending || posting;
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [visibilityOpen, setVisibilityOpen] = useState(false);

  // Decision 8: the composer says what happens to this story afterwards. The
  // numbers come from the server (services/storyRetentionPolicy.ts) so the copy
  // cannot outlive the configuration it describes.
  //
  // When the policy cannot be read, the composer says so and holds Share. The
  // owner's instruction, 2026-09-22: "Do not silently omit retention
  // information when the policy endpoint fails. Show an explicit unavailable
  // state. If no valid policy can be established, preserve the draft and offer
  // retry before accepting publication under undisclosed terms."
  //
  // Holding Share is the part that has teeth. An unavailable line above a
  // working Share button is still publication under undisclosed terms; it just
  // says so first. The draft — media, caption, visibility, viewer-list
  // toggle — is never touched by any of this, so retry costs the user nothing
  // and a failure costs them nothing either.
  const [retention, setRetention] = useState<StoryRetentionResult | null>(null);
  const [retentionLoading, setRetentionLoading] = useState(false);

  const loadRetention = React.useCallback(() => {
    let live = true;
    setRetentionLoading(true);
    void fetchStoryRetentionPolicy().then((r) => {
      if (!live) return;
      setRetention(r);
      setRetentionLoading(false);
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!visible) return;
    return loadRetention();
  }, [visible, loadRetention]);

  const retentionKnown = retention?.status === 'ok';

  const mediaComposer = useMediaComposer('story');

  function handleMediaResult(asset: import('expo-image-picker').ImagePickerAsset) {
    if (locked || !mounted.current || !access()?.owner.isCurrent()) return;
    stamp.select(asset);
    setMediaUri(asset.uri);
    setMediaType(asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg'));
  }

  function closeVisibility() {
    tripRead.current++;
    setTrips(null);
    setVisibilityOpen(false);
  }

  async function chooseCrew() {
    const request = ++tripRead.current;
    const owner = access()?.owner;
    if (!owner?.isCurrent()) { setTrips('failed'); return; }
    const current = () => request === tripRead.current && mounted.current && owner.isCurrent();
    setTrips('loading');
    try {
      const rows = await listMyTrips({ owner, isCurrent: current });
      if (current()) setTrips(rows.filter(row => row.id && (!defaultTripId || row.id === defaultTripId)));
    } catch {
      if (current()) setTrips('failed');
    }
  }

  /** The attempt lost its access, but the same login is still here to try again. */
  const interrupted = (owner: MessagingOwnerRequest) =>
    mounted.current && !owner.isCurrent() && !!access()?.owner.isCurrent();

  async function finishCheck(item: StoryCheck, journal: StoryJournal) {
    if (!mounted.current || !journal.owner.isCurrent()) return;
    await journal.clear(item);
    if (!mounted.current || !journal.owner.isCurrent()) return;
    handleReset();
    onPosted?.();
    onClose();
  }

  // Reopening never uploads or creates a Story. Only an explicit second action
  // can finish a missing stamp, and only after checking the same live Story.
  async function recover(forget = false) {
    const held = access();
    if (!pending || !held?.journal || postLockRef.current || !mounted.current) return;
    const { owner, journal } = held;
    if (!owner.isCurrent()) { setNotice('Couldn’t finish the check. Try again later.'); return; }
    const release = journal.claim();
    if (!release) { setNotice('Another check is in progress. Try again shortly.'); return; }
    postLockRef.current = true;
    setPosting(true);
    const current = () => mounted.current && owner.isCurrent();
    try {
      let item = await journal.load();
      if (!current()) return;
      if (!item || item.id !== pending.id || item.stage !== pending.stage) { await readProgress(); return; }
      if (forget) {
        const answer = await cancelStoryPublication(item.id, item.input, owner);
        if (!current()) return;
        if (!answer) {
          setNotice('Couldn’t get a final answer, so this check is still saved. Connect and try again later.');
          return;
        }
        await journal.clear(item);
        if (!current()) return;
        onClose();
        if (answer === 'shared') {
          Alert.alert('This story was shared', 'It was already posted, so there is nothing to cancel. Look for it in Your story.');
          onCheckLater?.();
        } else Alert.alert('Share cancelled', 'This story was not posted and won’t be. You can share the photo or video again.');
        return;
      }
      const story = await confirmStoryPublication(item.input, owner);
      if (!current()) return;
      if (story === 'no_answer') { setNotice('Couldn’t finish the check. Try again later.'); return; }
      if (!story || (item.stage === 'stamp' && item.storyId !== story.id)) {
        setNotice('No matching active story was confirmed. Check again later.');
        setRetryStamp(false);
        return;
      }
      if (item.wantsStamp) {
        if (item.stage === 'publication') {
          item = { ...item, stage: 'stamp', storyId: story.id };
          await journal.save(item);
          if (!current()) return;
          setPending(item);
        }
        const issued = await readRecordingStamp(owner, 'story', story.id);
        if (!current()) return;
        if (!issued) {
          if (!retryStamp || !item.seal) {
            setRetryStamp(!!item.seal);
            setNotice(item.seal ? 'Story confirmed. Retry the stamp without sharing again.'
              : 'Story confirmed. The stamp is still unconfirmed. You can check again later.');
            return;
          }
          await retryUploadedStoryStamp(owner, item.input.mediaUrl, story.id, item.seal);
        }
      }
      await finishCheck(item, journal);
    } catch {
      if (current()) setNotice('Couldn’t finish the check. Try again later.');
    } finally {
      release();
      postLockRef.current = false;
      if (interrupted(owner)) setNotice('Couldn’t finish the check. Try again later.');
      if (mounted.current) setPosting(false);
    }
  }

  async function handlePost() {
    if (postLockRef.current || !mounted.current || visibilityOpen) return;
    if (visibility === 'trip_crew' && !tripId) { Alert.alert('Choose a trip before sharing.'); return; }
    const held = access();
    if (!held?.owner.isCurrent()) { Alert.alert('Please sign in again and reopen your story.'); return; }
    const { owner, journal } = held;
    const current = () => mounted.current && owner.isCurrent();
    if (!journal || restore !== 'editor') return;
    if (!mediaUri) { Alert.alert('Pick media first'); return; }
    // Publication is held until this deployment's retention windows are known.
    // The draft is left exactly as it is — nothing below this line runs, and
    // handleReset is not called — so the user retries rather than re-picks.
    if (!retentionKnown) {
      Alert.alert(
        "We can't post this yet",
        "We couldn't load how long your story is kept after it expires, and we won't post it without telling you first. Your draft is saved. Try again in a moment.",
        [{ text: 'OK' }, { text: 'Retry', onPress: () => { loadRetention(); } }],
      );
      return;
    }
    const recording = stamp.selected;
    const session = recording?.session.owner ?? owner;
    if (!session.isCurrent() || session.ownerId !== owner.ownerId || session.sessionId !== owner.sessionId) return;
    const release = journal.claim();
    if (!release) { Alert.alert('Another share is in progress. Try again shortly.'); return; }
    const published = async (story: Story, item: StoryCheck) => {
      if (!current() || !session.isCurrent()) return;
      if (item.wantsStamp) {
        if (!recording || (item.stage === 'stamp' && item.storyId !== story.id)) return;
        if (item.stage === 'publication') {
          item = { ...item, stage: 'stamp', storyId: story.id };
          await journal.save(item);
          if (!current() || !session.isCurrent()) return;
          setPending(item);
        }
        if (!(await stamp.finish({ recording, type: 'story', id: story.id }))) return;
      }
      await finishCheck(item, journal);
    };
    postLockRef.current = true;
    setPosting(true);
    try {
      const prior = await journal.load();
      if (!current() || !session.isCurrent()) return;
      if (prior?.id !== pending?.id || prior?.stage !== pending?.stage) {
        await readProgress();
        return;
      }
      if (pending) {
        // The live recording lost its access. The saved check can still finish the stamp.
        if (pending.wantsStamp && !recording) { await readProgress(); return; }
        if (stamp.pending && pending.stage === 'stamp' && stamp.pending.id === pending.storyId) {
          if (await stamp.finish(stamp.pending)) await finishCheck(pending, journal);
          return;
        }
        setUploadProgress('Checking your published stories…');
        const receipt = await confirmStoryPublication(pending.input, session);
        if (receipt === 'no_answer') { if (current()) Alert.alert('Couldn’t finish the check. Try again later.'); }
        else if (receipt) await published(receipt, pending);
        else if (current()) Alert.alert('No matching active story was confirmed. Check again later.');
        return;
      }
      // Upload the local file through the server pipeline, which returns the
      // storage path POST /stories will accept.
      //
      // A branch here used to forward mediaUri unchanged when it already looked
      // like an http(s) URL, commented "already a remote URL (e.g. re-share from
      // another source)". Re-share was evidently intended, but the branch was
      // unreachable: setMediaUri is only ever called with ImagePickerAsset.uri
      // (a file:// or content:// local URI) or null. It is removed rather than
      // left dormant because POST /stories now rejects any mediaUrl that is not
      // an app-storage object this user uploaded — so the branch would have
      // turned into a silent 400 the moment someone revived it, and they would
      // have had no reason to suspect the server. Reviving re-share needs a
      // server-side upload-and-copy into the sharer's own object, not a URL
      // passthrough.
      setUploadProgress('Uploading media...');
      if (stamp.enabled && (!recording || recording.uri !== mediaUri)) { Alert.alert('Recording stamp unavailable', 'Turn it off to share this video.'); return; }
      let uploaded: string | null;
      if (recording) {
        const receipt = await uploadMedia({ uri: mediaUri, mimeType: mediaType, type: 'video' },
          { recording, maxVideoDurationSeconds: mediaComposer.policy.videoMaxDuration ?? 60 }, recording.session.owner);
        if (!current() || !session.isCurrent()) return;
        if (!receipt.ok || !receipt.captureAccepted || !recording.session.owner.isCurrent()) {
          Alert.alert('Recording upload not confirmed', errorCopy(receipt.message, 'Try again or turn off the recording stamp.')); return;
        }
        uploaded = receipt.url;
      } else uploaded = await uploadStoryMedia(mediaUri, mediaType, session);
      if (!current() || !session.isCurrent()) return;
      setUploadProgress(null);
      if (!uploaded) {
        Alert.alert('Upload failed', 'Could not upload your media. Please check your connection and try again.');
        return;
      }
      const publicUrl = uploaded;

      const input: CreateStoryInput = {
        mediaUrl: publicUrl,
        mediaType,
        caption: caption.trim() || null,
        visibility,
        closeFriendsOnly: visibility === 'close_friends',
        tripId: (visibility === 'trip_crew' ? tripId : null) ?? null,
        hideViewerList,
      };
      setUploadProgress('Confirming your story…');
      const item = prepareStoryCheck(input, recording);
      await journal.save(item);
      if (!current() || !session.isCurrent()) return;
      setPending(item);
      const result = await createStory(input, session, item.id);
      if (!current() || !session.isCurrent()) return;
      if (result.ok) await published(result.story, item);
      else if (!result.uncertain) {
        await journal.clear(item);
        if (!current()) return;
        setPending(null);
        Alert.alert('Could not post story', errorCopy(result.message, 'Please try again.', UNCONFIRMED_CHANGE));
      } else if (result.notSent) Alert.alert('Couldn’t finish sharing', 'Check your connection and try again.');
    } catch {
      if (current()) Alert.alert('Couldn’t verify story progress', 'Try again when your device storage and connection are available.');
    } finally {
      release();
      postLockRef.current = false;
      if (mounted.current) { setPosting(false); setUploadProgress(null); }
      if (interrupted(session)) Alert.alert('Couldn’t finish sharing', 'Check your connection and try again.');
    }
  }

  function handleReset() {
    setPending(null);
    stamp.reset();
    setMediaUri(null);
    setCaption('');
    setVisibility('public');
    setCrewTrip(null);
    closeVisibility();
    setHideViewerList(false);
  }

  function handleClose() {
    if (postLockRef.current) return;
    if (pending && !stamp.pending) {
      Alert.alert('Close confirmation?', 'Your story may already be shared. Check Your story before sharing again.', [
        { text: 'Keep open', style: 'cancel' },
        { text: 'Close', onPress: () => { if (mounted.current && !postLockRef.current) { handleReset(); onClose(); onCheckLater?.(); } } },
      ]);
      return;
    }
    if (stamp.pending) { handleReset(); onPosted?.(); onClose(); return; }
    if (mediaUri || caption.trim()) {
      Alert.alert('Discard story?', 'Your story draft will be lost.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => { handleReset(); onClose(); } },
      ]);
    } else {
      onClose();
    }
  }

  const selectedVis = VISIBILITY_OPTIONS.find((o) => o.value === visibility) ?? VISIBILITY_OPTIONS[0];

  if (!visible) return null;

  if (restore !== 'editor') {
    const close = () => { if (!postLockRef.current) { onClose(); if (pending) onCheckLater?.(); } };
    const forget = () => Alert.alert('Forget this check?', 'If your story wasn’t posted yet, this cancels it for good. If it was already posted, it stays up. This needs a connection.', [
      { text: 'Keep check', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: () => { void recover(true); } },
    ]);
    return (
      <Modal visible onRequestClose={close}>
        <View style={[s.root, { paddingTop: insets.top }]}>
          <View style={s.header}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close story" disabled={posting} onPress={close} hitSlop={11}>
              <X size={22} color={color.ink} />
            </Pressable>
            <Text style={s.title}>Story status</Text>
          </View>
          <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
            <Text accessibilityLiveRegion="polite" style={s.retentionNote}>
              {restore === 'reading' ? 'Looking for a saved check…' : restore === 'failed'
                ? 'Couldn’t read story progress. Unlock your device or reopen after signing in.'
                : posting ? 'Checking story progress…' : notice || 'Your story may already be shared. Check without sharing again.'}
            </Text>
            {restore === 'reading' || posting ? <ActivityIndicator accessible accessibilityLabel="Checking story progress" /> :
              <Pressable accessibilityRole="button" style={s.postBtn} onPress={() => restore === 'failed' ? readProgress() : recover()}>
                <Text style={s.postBtnText}>{restore === 'failed' ? 'Retry saved check' : retryStamp ? 'Retry stamp' : 'Check status'}</Text>
              </Pressable>}
            {restore === 'saved' && !posting && <Pressable accessibilityRole="button" onPress={forget}>
              <Text style={s.retentionNote}>Forget saved check</Text>
            </Pressable>}
          </ScrollView>
        </View>
      </Modal>
    );
  }

  return (
    <Modal keepsText visible={visible} animationType="slide" statusBarTranslucent onRequestClose={handleClose}>
      <View style={[s.root, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close story" disabled={posting} onPress={handleClose} hitSlop={11}>
            <X size={22} color={color.ink} />
          </Pressable>
          <Text style={s.title}>New Story</Text>
          <Pressable
            accessibilityLabel={stamp.pending ? 'Retry stamp' : pending ? 'Check status' : 'Share'}
            accessibilityRole="button"
            onPress={handlePost}
            disabled={!mediaUri || posting || !retentionKnown}
            accessibilityState={{ busy: Boolean(posting), disabled: !mediaUri || posting || !retentionKnown }}
            style={[s.postBtn, (!mediaUri || posting || !retentionKnown) && s.postBtnDisabled]}
          >
            {posting
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={s.postBtnText}>{stamp.pending ? 'Retry stamp' : pending ? 'Check status' : 'Share'}</Text>
            }
          </Pressable>
        </View>

        {pending && !stamp.pending && !posting && <Text accessibilityRole="alert" style={[s.retentionNote, { color: color.signal }]}>
          Your story may already be shared. Check status to look for it without sharing again.
        </Text>}
        {/* Three states, and none of them is silence. The loading state is
            named rather than blank because a blank row followed by a sentence
            appearing is how a user misses the sentence. */}
        {retention?.status === 'ok' ? (
          <Text style={s.retentionNote}>{composerRetentionLine(retention.policy)}</Text>
        ) : retention?.status === 'unavailable' ? (
          <View style={s.retentionUnavailable}>
            <Text style={s.retentionUnavailableText}>
              {retentionUnavailableLine(retention.reason)}
            </Text>
            <Pressable
              onPress={loadRetention}
              disabled={retentionLoading}
              accessibilityRole="button"
              accessibilityLabel="Retry loading retention policy" accessibilityState={{ busy: retentionLoading }}
              hitSlop={8}
              style={s.retentionRetry}
            >
              {retentionLoading
                ? <ActivityIndicator size="small" color={color.signal} />
                : <Text style={s.retentionRetryText}>Retry</Text>
              }
            </Pressable>
          </View>
        ) : (
          <Text style={s.retentionNote}>Checking how long this story is kept…</Text>
        )}

        {uploadProgress ? (
          <View style={s.uploadBanner}>
            <ActivityIndicator size="small" color={color.deep} />
            <Text style={s.uploadText}>{uploadProgress}</Text>
          </View>
        ) : null}

        <KeyboardSafeView
          scrollViewProps={{ style: { flex: 1 } }}
          contentContainerStyle={{ padding: space.lg, gap: space.lg }}
        >
          {/* Media picker */}
          {mediaUri ? (
            <View style={s.previewContainer}>
              {/* mediaUri is always a local device file URI (file:// or content://)
                  set by the media picker — never a stored bucket URL — so no
                  signed-URL hydration is needed here. */}
              {mediaType.startsWith('video/') ? <SharedVideoPlayer uri={mediaUri} autoplay={visible} muted style={s.preview} />
                : <Image source={{ uri: mediaUri }} style={s.preview} resizeMode="cover" />}
              <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove story media" disabled={locked} onPress={() => { stamp.select(null); setMediaUri(null); }} style={s.clearMedia}>
                <X size={16} color="#fff" />
              </Pressable>
            </View>
          ) : (
            <MediaPickerButton
              composer={{ ...mediaComposer, onPickResult: handleMediaResult }}
              variant="area" recordingStamp
              label="Add photo or video"
              sheetTitle="New Story"
            />
          )}

          {stamp.recording?.uri === mediaUri && mediaUri && <RecordingStampOption selected={stamp.enabled}
            disabled={locked} onChange={stamp.setEnabled} />}
          {stamp.stampError ? <View><Text accessibilityRole="alert">{stamp.stampError}</Text>
            <SmallButton label="Retry recording stamp" onPress={() => void handlePost()} />
            <SmallButton label="Done" onPress={handleClose} /></View> : null}
          {/* Caption */}
          <TextInput
            style={s.captionInput}
            placeholder="Add a caption... (optional)" accessibilityLabel="Caption (optional)"
            placeholderTextColor={color.mute}
            value={caption}
            editable={!locked}
            onChangeText={setCaption}
            maxLength={1000}
            multiline
            returnKeyType="default"
          />
          <Text style={s.charCount}>{caption.length}/1000</Text>

          {/* Visibility selector */}
          <Pressable accessibilityRole="button" disabled={locked} style={s.visRow} onPress={() => setVisibilityOpen(true)}>
            <selectedVis.Icon size={16} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={s.visLabel}>{selectedVis.label}</Text>
              <Text style={s.visSub}>{visibility === 'trip_crew' && crewTrip ? crewTrip.title + (crewTrip.startDate ? ' · ' + crewTrip.startDate : '') : selectedVis.sub}</Text>
            </View>
            <ChevronDown size={16} color={color.mute} />
          </Pressable>

          {/* Hide viewer list toggle */}
          <Pressable accessibilityRole="switch" accessibilityLabel="Hide viewer list" accessibilityHint="Only you can see who viewed this story" accessibilityState={{ checked: hideViewerList }} disabled={locked} style={s.toggleRow} onPress={() => setHideViewerList((v) => !v)}>
            <View style={{ flex: 1 }}>
              <Text style={s.toggleLabel}>Hide viewer list</Text>
              <Text style={s.toggleSub}>Only you can see who viewed this story</Text>
            </View>
            <View style={[s.toggle, hideViewerList && s.toggleOn]}>
              <View style={[s.toggleKnob, hideViewerList && s.toggleKnobOn]} />
            </View>
          </Pressable>

          {visibility === 'close_friends' && (
            <View style={s.infoBanner}>
              <Heart size={14} color={color.signal} fill={color.signal} />
              <Text style={s.infoText}>Only people on your Close Friends list will see this story.</Text>
            </View>
          )}
        </KeyboardSafeView>

        {/* Visibility picker sheet */}
        {visibilityOpen && (
          <Modal visible={visibilityOpen} transparent animationType="slide" onRequestClose={closeVisibility}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close audience picker" style={s.sheetOverlay} onPress={closeVisibility} />
            <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <View style={s.sheetHandle} />
              <Text style={s.sheetTitle}>{trips ? 'Choose a trip crew' : 'Who can see this story?'}</Text>
              {trips ? (
                <>
                  {trips === 'loading' ? <ActivityIndicator accessible accessibilityLabel="Loading your trips" /> :
                    trips === 'failed' ? <Pressable accessibilityRole="button" onPress={chooseCrew} style={s.visOption}>
                      <Text style={s.visOptionLabel}>Could not load trips. Try again</Text>
                    </Pressable> : trips.length === 0 ? <Text style={s.visOptionSub}>No available trips found.</Text> : (
                      <ScrollView style={{ maxHeight: 300 }}>
                        {trips.map(trip => (
                          <Pressable key={trip.id} accessibilityRole="button" style={s.visOption}
                            onPress={() => {
                              if (!access()?.owner.isCurrent()) return;
                              setCrewTrip({ id: trip.id, title: trip.title, startDate: trip.startDate });
                              setVisibility('trip_crew');
                              closeVisibility();
                            }}>
                            <View>
                              <Text style={s.visOptionLabel}>{trip.title}</Text>
                              <Text style={s.visOptionSub}>{[trip.destinationCity, trip.startDate, trip.endDate].filter(Boolean).join(' · ')}</Text>
                            </View>
                          </Pressable>
                        ))}
                      </ScrollView>
                    )}
                  <Pressable accessibilityRole="button" style={s.visOption} onPress={() => { tripRead.current++; setTrips(null); }}>
                    <Text style={s.visOptionLabel}>Back to audiences</Text>
                  </Pressable>
                </>
              ) : VISIBILITY_OPTIONS.map((opt) => (
                <Pressable
                  accessibilityState={{ selected: Boolean(visibility === opt.value) }}
                  key={opt.value}
                  style={[s.visOption, visibility === opt.value && s.visOptionActive]}
                  accessibilityRole="button"
                  onPress={() => {
                    if (opt.value === 'trip_crew') { void chooseCrew(); return; }
                    setVisibility(opt.value);
                    closeVisibility();
                  }}
                >
                  <opt.Icon size={18} color={visibility === opt.value ? color.deep : color.mute} />
                  <View style={{ flex: 1 }}>
                    <Text style={[s.visOptionLabel, visibility === opt.value && s.visOptionLabelActive]}>{opt.label}</Text>
                    <Text style={s.visOptionSub}>{opt.sub}</Text>
                  </View>
                  {visibility === opt.value && <View style={s.visCheck} />}
                </Pressable>
              ))}
            </View>
          </Modal>
        )}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.md },
  title: { flex: 1, ...t.heading, color: color.ink, textAlign: 'center' },
  postBtn: { backgroundColor: color.signal, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, minWidth: 60, alignItems: 'center' },
  postBtnDisabled: { opacity: 0.4 },
  postBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  uploadBanner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: '#EAF2F4' },
  uploadText: { ...t.small, color: color.deep },
  retentionNote: {
    ...t.small,
    color: color.mute,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
  },
  retentionUnavailable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: '#FFF0EE',
  },
  retentionUnavailableText: { flex: 1, ...t.small, color: color.signal, fontSize: 12 },
  retentionRetry: { paddingHorizontal: space.md, paddingVertical: space.xs, minWidth: 56, alignItems: 'center' },
  retentionRetryText: { ...t.small, color: color.signal, fontWeight: '700' },
  mediaPicker: { flexDirection: 'row', gap: space.md },
  mediaBtn: { flex: 1, borderWidth: 2, borderColor: color.haze, borderStyle: 'dashed', borderRadius: radius.md, paddingVertical: space.xl, alignItems: 'center', gap: space.sm },
  mediaBtnText: { ...t.small, color: color.mute, fontWeight: '600' },
  previewContainer: { borderRadius: radius.md, overflow: 'hidden', aspectRatio: aspect.story, maxHeight: 320, alignSelf: 'center', width: '60%' },
  preview: { flex: 1, backgroundColor: color.haze },
  clearMedia: { position: 'absolute', top: 8, left: 8, width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  captionInput: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, ...t.body, color: color.ink, minHeight: 80, textAlignVertical: 'top' },
  charCount: { ...t.small, color: color.mute, textAlign: 'right' },
  visRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md },
  visLabel: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  visSub: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md },
  toggleLabel: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  toggleSub: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 },
  toggle: { width: 44, height: 24, borderRadius: 12, backgroundColor: color.haze, padding: 2 },
  toggleOn: { backgroundColor: color.signal },
  toggleKnob: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, backgroundColor: '#fff' },
  toggleKnobOn: { transform: [{ translateX: 20 }] },
  infoBanner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: '#FFF0EE', borderRadius: radius.md, padding: space.md },
  infoText: { flex: 1, ...t.small, color: color.signal, fontSize: 12 },
  sheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { backgroundColor: color.paper, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: space.lg },
  sheetHandle: { width: 36, height: 4, backgroundColor: color.haze, borderRadius: 2, alignSelf: 'center', marginBottom: space.lg },
  sheetTitle: { ...t.heading, color: color.ink, marginBottom: space.md },
  visOption: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md },
  visOptionActive: { backgroundColor: '#EAF2F4' },
  visOptionLabel: { ...t.bodyStrong, color: color.ink },
  visOptionLabelActive: { color: color.deep },
  visOptionSub: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 },
  visCheck: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.deep },
});
