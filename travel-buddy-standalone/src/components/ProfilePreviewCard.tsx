import React, { useState, useEffect } from 'react';
import {
  View, Pressable, ScrollView, StyleSheet,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { UserRoundX, WifiOff } from 'lucide-react-native';
import { getPublicProfile, type PublicProfileCard } from '../services/profile.ts';
import { space } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { countWord } from '../lib/countWord.ts';
import { PersonPassport } from './interaction/PersonPassport.tsx';
import { ShimmerBox } from './ui/ShimmerBox.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, sheetLook } from './ui/SheetParts.tsx';

interface Props {
  username: string | null;
  visible: boolean;
  onClose: () => void;
}

export function ProfilePreviewCard(props: Props) {
  // A preview opened from a different comment must never render the previous
  // person's card or send its navigation action to the newly selected handle.
  return <Preview key={JSON.stringify([props.visible, props.username])} {...props} />;
}

function Preview({ username, visible, onClose }: Props) {
  const [profile, setProfile] = useState<PublicProfileCard | null>(null);
  const [state, setState] = useState<'loading' | 'loaded' | 'missing' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!visible || !username) return;
    let current = true;
    setState('loading');
    getPublicProfile(username)
      .then(res => {
        if (!current) return;
        if (res.ok && res.data) {
          setProfile(res.data);
          setState('loaded');
        } else setState(res.errorKind === 'not_found' ? 'missing' : 'failed');
      })
      .catch(() => { if (current) setState('failed'); });
    return () => { current = false; };
  }, [visible, username, attempt]);

  function handleViewProfile() {
    if (!username) return;
    // BUG CC/CD fix: defer navigation until after the sheet close animation.
    closeThenNavigate(onClose, `/u/${username}`);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrimAround} onPress={onClose}>
        <Pressable accessible={false} style={[sheetLook.page, s.sheet]} onPress={() => {}}>
          <SheetHandle />
          <SheetHeader title="Passport" onClose={onClose} closeLabel="Close profile preview" />

          {state === 'loading' && (
            <View accessible accessibilityLabel="Loading profile" accessibilityState={{ busy: true }} style={s.waiting}>
              <View style={s.waitingPage}>
                <ShimmerBox width={116} height={116} borderRadius={22} />
                <View style={s.waitingWords}>
                  <ShimmerBox width="86%" height={26} borderRadius={10} />
                  <ShimmerBox width="54%" height={16} borderRadius={8} />
                </View>
              </View>
              <ShimmerBox width="100%" height={56} borderRadius={28} />
            </View>
          )}

          {state === 'missing' && <SheetMessage icon={UserRoundX} title="User not found" />}

          {state === 'failed' && (
            <SheetMessage icon={WifiOff} failed title="Could not load this profile." action={{ label: 'Retry profile', onPress: () => setAttempt(n => n + 1) }} />
          )}

          {profile && state === 'loaded' && (
            <>
              <ScrollView style={s.scroll} contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
                <PersonPassport
                  name={primaryIdentityText({ displayName: profile.displayName, username: profile.username })}
                  handle={secondaryIdentityText({ displayName: profile.displayName, username: profile.username })}
                  username={profile.username}
                  avatarUrl={profile.avatarUrl}
                  bio={profile.bio}
                  counts={[
                    { n: profile.tripCount ?? 0, label: countWord(profile.tripCount ?? 0, 'Trips') },
                    { n: profile.stampCount ?? 0, label: countWord(profile.stampCount ?? 0, 'Stamps') },
                  ]}
                />
              </ScrollView>
              {!profile.private && (
                <SheetFoot><SheetButton label="View full profile" onPress={handleViewProfile} /></SheetFoot>
              )}
            </>
          )}
          <SheetEnd />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '92%' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: SHEET_PAD, paddingBottom: space.xs },
  waiting: { paddingHorizontal: SHEET_PAD, gap: space.lg },
  waitingPage: { flexDirection: 'row', gap: space.lg, padding: 18, borderRadius: corner.card, backgroundColor: brand.soft },
  waitingWords: { flex: 1, justifyContent: 'flex-end', gap: space.md },
});
