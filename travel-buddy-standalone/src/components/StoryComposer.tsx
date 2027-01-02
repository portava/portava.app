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
  View, Text, Pressable, StyleSheet, useWindowDimensions,
  Image, Alert, ActivityIndicator, ScrollView,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { X, Check, ChevronDown, Clock, Lock, Users, Globe, Heart, UserCheck } from 'lucide-react-native';
import { useMediaComposer } from '../hooks/useMediaComposer.ts';
import { MediaPickerButton } from './ui/MediaPickerButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, avatar, aspect, layout } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { TiltHeading } from './ui/TiltHeading.tsx';
import { choice, DANGER, DANGER_GROUND, FieldInput, sheet, SheetHead, SwitchMark } from './ui/formKit.tsx';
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
import { SmallButton } from './ui/SmallButton.tsx'; import { webState } from '../lib/spokenOnWeb.ts';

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
  const insets = useSafeAreaInsets(); const viewport = useWindowDimensions();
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

  const idle = !mediaUri || !retentionKnown; // nothing to share yet
  // The whole story is seen, and the caption below it before anybody scrolls: 480 is what the rest of the page takes.
  const tall = Math.max(200, Math.min(viewport.height * 0.52, viewport.height - insets.top - insets.bottom - 480));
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
            <TiltHeading style={s.title} lead="Story" accent="status" size={42} accentColor={brand.strong} />
            <Pressable accessibilityRole="button" accessibilityLabel="Close story" disabled={posting} onPress={close} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8}>
              <X size={22} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={s.form}>
            <Text accessibilityLiveRegion="polite" style={s.status}>
              {restore === 'reading' ? 'Looking for a saved check…' : restore === 'failed'
                ? 'Couldn’t read story progress. Unlock your device or reopen after signing in.'
                : posting ? 'Checking story progress…' : notice || 'Your story may already be shared. Check without sharing again.'}
            </Text>
            {restore === 'reading' || posting ? <ActivityIndicator accessible accessibilityLabel="Checking story progress" color={brand.ink} style={s.waiting} /> :
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, pressed && choice.pressed]} onPress={() => restore === 'failed' ? readProgress() : recover()}>
                <Text style={sheet.mainText}>{restore === 'failed' ? 'Retry saved check' : retryStamp ? 'Retry stamp' : 'Check status'}</Text>
              </Pressable>}
            {restore === 'saved' && !posting && <Pressable accessibilityRole="button" onPress={forget} style={({ pressed }) => [sheet.second, pressed && choice.pressed]}>
              <Text style={sheet.secondText}>Forget saved check</Text>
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
          <TiltHeading style={s.title} lead="New" accent="Story" size={42} accentColor={brand.strong} />
          <Pressable accessibilityRole="button" accessibilityLabel="Close story" disabled={posting} onPress={handleClose} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8}>
            <X size={22} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>

        <KeyboardSafeView
          scrollViewProps={{ style: { flex: 1 } }}
          contentContainerStyle={s.form}
        >
          {/* Media picker */}
          {mediaUri ? (
            <View style={[s.previewContainer, { height: tall }]}>
              {/* mediaUri is always a local device file URI (file:// or content://)
                  set by the media picker — never a stored bucket URL — so no
                  signed-URL hydration is needed here. */}
              {mediaType.startsWith('video/') ? <SharedVideoPlayer uri={mediaUri} autoplay={visible} muted style={s.preview} />
                : <Image source={{ uri: mediaUri }} style={s.preview} resizeMode="cover" />}
              <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove story media" disabled={locked} onPress={() => { stamp.select(null); setMediaUri(null); }} style={({ pressed }) => [s.clearMedia, pressed && choice.pressed]}>
                <X size={21} strokeWidth={2.3} color={brand.paper} />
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
          {stamp.stampError ? <View style={s.stampProblem}><Text accessibilityRole="alert" style={s.stampError}>{stamp.stampError}</Text>
            <SmallButton label="Retry recording stamp" onPress={() => void handlePost()} />
            <SmallButton label="Done" onPress={handleClose} /></View> : null}
          {/* Caption */}
          <View>
          <FieldInput
            style={s.captionInput}
            placeholder="Add a caption... (optional)" accessibilityLabel="Caption (optional)"
            value={caption}
            editable={!locked}
            onChangeText={setCaption}
            maxLength={1000}
            multiline
            returnKeyType="default"
          />
          {caption ? <Text style={s.charCount}>{caption.length}/1000</Text> : null}
          </View>

          {/* Hide viewer list toggle */}
          <Pressable accessibilityRole="switch" accessibilityLabel="Hide viewer list" accessibilityHint="Only you can see who viewed this story" accessibilityState={{ checked: hideViewerList }} {...webState({ checked: hideViewerList }, 'switch')} disabled={locked} style={({ pressed }) => [s.toggleRow, pressed && choice.pressed]} onPress={() => setHideViewerList((v) => !v)}>
            <View style={{ flex: 1 }}>
              <Text style={s.toggleLabel}>Hide viewer list</Text>
              <Text style={s.toggleSub}>Only you can see who viewed this story</Text>
            </View>
            <SwitchMark on={hideViewerList} />
          </Pressable>

          {visibility === 'close_friends' && (
            <View style={s.infoBanner}>
              <Heart size={20} strokeWidth={2.2} color={brand.ink} fill={brand.orange} />
              <Text style={s.infoText}>Only people on your Close Friends list will see this story.</Text>
            </View>
          )}
        </KeyboardSafeView>

        <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        {/* What a person must know before they share stands beside the button, also when the page above is scrolled. */}
        <Know low={viewport.height / viewport.fontScale < LOW}>{pending && !stamp.pending && !posting && <Text accessibilityRole="alert" style={s.mayBeShared}>
          Your story may already be shared. Check status to look for it without sharing again.
        </Text>}
        {/* Three states, and none of them is silence. The loading state is
            named rather than blank because a blank row followed by a sentence
            appearing is how a user misses the sentence. */}
        {retention?.status === 'ok' ? (
          <View style={s.kept}><Clock size={20} strokeWidth={2.2} color={brand.ink} /><Text style={s.keptText}>{composerRetentionLine(retention.policy)}</Text></View>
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
              style={({ pressed }) => [s.retentionRetry, pressed && choice.pressed]}
            >
              {retentionLoading
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={s.retentionRetryText}>Retry</Text>
              }
            </Pressable>
          </View>
        ) : (
          <View style={s.kept}><Clock size={20} strokeWidth={2.2} color={brand.secondary} /><Text style={s.keptText}>Checking how long this story is kept…</Text></View>
        )}</Know>
        {/* Who will see it is known, and changed, beside the button that posts it: on a small phone the page above is scrolled. */}
        <Pressable accessibilityRole="button" disabled={locked} style={({ pressed }) => [s.visRow, pressed && choice.pressed]} onPress={() => setVisibilityOpen(true)}>
          <selectedVis.Icon size={24} strokeWidth={2.2} color={brand.accent} />
          <View style={{ flex: 1 }}>
            <Text style={s.visLabel}>{selectedVis.label}</Text>
            <Text style={s.visSub}>{visibility === 'trip_crew' && crewTrip ? crewTrip.title + (crewTrip.startDate ? ' · ' + crewTrip.startDate : '') : selectedVis.sub}</Text>
          </View>
          <ChevronDown size={22} strokeWidth={2.3} color={brand.paper} />
        </Pressable>
        {uploadProgress ? (
          <View style={s.uploadBanner}>
            <ActivityIndicator size="small" color={brand.ink} />
            <Text style={s.uploadText}>{uploadProgress}</Text>
          </View>
        ) : null}
          <Pressable
            accessibilityLabel={stamp.pending ? 'Retry stamp' : pending ? 'Check status' : 'Share'}
            accessibilityRole="button"
            onPress={handlePost}
            disabled={!mediaUri || posting || !retentionKnown}
            accessibilityState={{ busy: Boolean(posting), disabled: !mediaUri || posting || !retentionKnown }}
            style={({ pressed }) => [sheet.main, idle && sheet.mainOff, pressed && choice.pressed]}
          >
            {posting
              ? <ActivityIndicator size="small" color={brand.ink} />
              : <Text style={[sheet.mainText, idle && sheet.mainTextOff]}>{stamp.pending ? 'Retry stamp' : pending ? 'Check status' : 'Share'}</Text>
            }
          </Pressable>
        </View>

        {/* Visibility picker sheet */}
        {visibilityOpen && (
          <Modal visible={visibilityOpen} transparent animationType="slide" onRequestClose={closeVisibility}>
            <View style={sheet.room}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close audience picker" style={sheet.shade} onPress={closeVisibility} onAccessibilityTap={closeVisibility} />
            <View style={[sheet.body, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <SheetHead title={trips ? 'Choose a trip crew' : 'Who can see this story?'} onClose={closeVisibility} />
              <View style={s.options}>
              {trips ? (
                <>
                  {trips === 'loading' ? <ActivityIndicator accessible accessibilityLabel="Loading your trips" color={brand.ink} style={s.waiting} /> :
                    trips === 'failed' ? <Pressable accessibilityRole="button" onPress={chooseCrew} style={s.visOption}>
                      <Text style={s.visOptionLabel}>Could not load trips. Try again</Text>
                    </Pressable> : trips.length === 0 ? <Text style={s.noTrips}>No available trips found.</Text> : (
                      <ScrollView style={{ maxHeight: 300 }} contentContainerStyle={{ gap: 8 }}>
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
                  <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={() => { tripRead.current++; setTrips(null); }}>
                    <Text style={sheet.secondText}>Back to audiences</Text>
                  </Pressable>
                </>
              ) : VISIBILITY_OPTIONS.map((opt) => (
                <Pressable
                  accessibilityState={{ selected: Boolean(visibility === opt.value) }} {...webState({ selected: Boolean(visibility === opt.value) })}
                  key={opt.value}
                  style={[s.visOption, visibility === opt.value && s.visOptionActive]}
                  accessibilityRole="button"
                  onPress={() => {
                    if (opt.value === 'trip_crew') { void chooseCrew(); return; }
                    setVisibility(opt.value);
                    closeVisibility();
                  }}
                >
                  <opt.Icon size={23} strokeWidth={2.2} color={visibility === opt.value ? brand.accent : brand.ink} />
                  <View style={{ flex: 1 }}>
                    <Text style={[s.visOptionLabel, visibility === opt.value && s.visOptionLabelActive]}>{opt.label}</Text>
                    <Text style={[s.visOptionSub, visibility === opt.value && s.visOptionSubActive]}>{opt.sub}</Text>
                  </View>
                  {visibility === opt.value && <Check size={22} strokeWidth={2.6} color={brand.paper} />}
                </Pressable>
              ))}
              </View>
            </View>
            </View>
          </Modal>
        )}
      </View>
    </Modal>
  );
}

/** All of the foot fits from here on. On a lower screen, or with larger letters, what must be known before scrolls above the audience and Share: neither of them ever leaves the page. */
const LOW = 560;
const Know = ({ low, children }: { low: boolean; children: React.ReactNode }) => (low
  ? <ScrollView style={s.know} contentContainerStyle={s.knowWords} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={s.knowWords}>{children}</View>);

const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' } as const;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  header: { ...COLUMN, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 10 },
  title: { flex: 1 },
  form: { ...COLUMN, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 28, gap: 12 },
  footer: { ...COLUMN, flexShrink: 1, paddingHorizontal: 20, paddingTop: 12, gap: 12, backgroundColor: brand.paper }, know: { flexGrow: 0, flexShrink: 1 }, knowWords: { gap: 12 },
  waiting: { alignSelf: 'flex-start', marginVertical: 14 },
  status: { ...voice.card, fontWeight: '700', color: brand.ink, marginBottom: 10 },
  mayBeShared: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: DANGER, backgroundColor: DANGER_GROUND, borderRadius: 20, padding: 16, overflow: 'hidden' },
  uploadBanner: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  uploadText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  kept: { flexDirection: 'row', gap: 11, paddingHorizontal: 4 },
  keptText: { flex: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  retentionUnavailable: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, borderRadius: 20, backgroundColor: DANGER_GROUND },
  retentionUnavailableText: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: DANGER },
  retentionRetry: { minWidth: 72, minHeight: 44, borderRadius: radius.pill, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  retentionRetryText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  previewContainer: { borderRadius: corner.card, overflow: 'hidden', aspectRatio: aspect.story, alignSelf: 'center', maxWidth: '100%', backgroundColor: brand.ink },
  preview: { flex: 1, backgroundColor: brand.ink },
  clearMedia: { position: 'absolute', top: 12, left: 12, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: 'rgba(20,20,22,0.72)', alignItems: 'center', justifyContent: 'center' },
  stampProblem: { gap: 10 },
  stampError: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: DANGER },
  // Written on the page itself, as large as it will be read on the story.
  captionInput: { backgroundColor: brand.paper, borderWidth: 0, borderRadius: 0, borderBottomWidth: 2, borderColor: brand.ink, paddingHorizontal: 0, paddingTop: 14, paddingBottom: 14, minHeight: 88, fontSize: 21, lineHeight: 27, fontWeight: '700', letterSpacing: -0.5 },
  charCount: { fontSize: 14, lineHeight: 19, color: brand.secondary, textAlign: 'right', marginTop: 6, fontVariant: ['tabular-nums'] },
  visRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, borderRadius: 22, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 10 },
  visLabel: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  visSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.onInk, marginTop: 1 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 74, borderRadius: 22, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 14 },
  toggleLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  toggleSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, marginTop: 1 },
  infoBanner: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: brand.tint, borderRadius: 20, padding: 16 },
  infoText: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  options: { paddingHorizontal: 20, paddingTop: 4, gap: 8 },
  noTrips: { ...voice.card, color: brand.ink, paddingVertical: 14 },
  visOption: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 66, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 12 },
  visOptionActive: { backgroundColor: brand.ink },
  visOptionLabel: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  visOptionLabelActive: { color: brand.paper },
  visOptionSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, marginTop: 1 },
  visOptionSubActive: { color: brand.onInk },
});
