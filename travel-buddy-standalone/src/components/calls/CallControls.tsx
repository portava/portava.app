/**
 * calls/CallControls — shared in-call control row (spec §15, §29).
 * Pure presentation; state and handlers come from CallContext via props.
 */
import React from 'react';
import { View, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import {
  Mic, MicOff, Video, VideoOff, SwitchCamera, Volume2, Phone, Minimize2, type LucideIcon,
} from 'lucide-react-native';
import { avatar } from '../../theme/tokens.ts'; import { brand } from '../../theme/brand.ts'; import { CALL, call } from './callLook.ts';

export function CallControls({
  micMuted, cameraOn, speakerOn, showVideoControls, muteDisabled,
  onToggleMute, onToggleCamera, onFlipCamera, onToggleSpeaker, onHangUp, onMinimize,
}: {
  micMuted: boolean;
  cameraOn: boolean;
  speakerOn: boolean;
  /** Video controls hidden on voice-only calls. */
  showVideoControls: boolean;
  /** Event-room listeners: mic control disabled (publishing denied server-side). */
  muteDisabled?: boolean;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onFlipCamera: () => void;
  onToggleSpeaker: () => void;
  onHangUp: () => void;
  onMinimize?: () => void;
}) {
  // Six buttons beside each other: smaller ones on the narrowest phones, so none of them leaves the page.
  const narrow = useWindowDimensions().width < 352;
  return (
    <View style={s.row}>
      <Ctl
        Icon={micMuted ? MicOff : Mic} narrow={narrow}
        label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
        active={micMuted}
        disabled={muteDisabled}
        onPress={onToggleMute}
      />

      {showVideoControls ? (
        <Ctl
          Icon={cameraOn ? Video : VideoOff} narrow={narrow}
          label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
          active={!cameraOn}
          onPress={onToggleCamera}
        />
      ) : null}

      {showVideoControls && cameraOn ? (
        <Ctl Icon={SwitchCamera} narrow={narrow} label="Flip camera" onPress={onFlipCamera} />
      ) : null}

      <Ctl
        Icon={Volume2} narrow={narrow}
        label={speakerOn ? 'Speaker off' : 'Speaker on'}
        active={speakerOn}
        onPress={onToggleSpeaker}
      />

      {onMinimize ? (
        <Ctl Icon={Minimize2} narrow={narrow} label="Minimize call" onPress={onMinimize} />
      ) : null}

      <Pressable
        style={({ pressed }) => [s.endBtn, narrow && s.endBtnNarrow, pressed && call.pressed]}
        onPress={onHangUp}
        accessibilityRole="button"
        accessibilityLabel="End call"
      >
        <View style={call.down}><Phone size={26} strokeWidth={2.2} color={CALL.words} /></View>
      </Pressable>
    </View>
  );
}

/** What is switched turns white with an ink drawing, so its state is seen at a glance and not by a shade of grey. */
function Ctl({ Icon, label, active, disabled, narrow, onPress }: {
  Icon: LucideIcon; label: string; active?: boolean; disabled?: boolean; narrow: boolean; onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [s.ctl, narrow && s.ctlNarrow, active && s.ctlActive, disabled && s.ctlDisabled, pressed && call.pressed]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      hitSlop={6}
    >
      <Icon size={23} strokeWidth={2.2} color={active ? brand.ink : CALL.words} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: { width: '100%', maxWidth: 520, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', paddingVertical: 14 },
  ctl: {
    width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2,
    backgroundColor: CALL.step,
    alignItems: 'center', justifyContent: 'center',
  },
  ctlNarrow: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2 },
  ctlActive: { backgroundColor: CALL.words },
  ctlDisabled: { opacity: 0.4 },
  endBtn: {
    width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2,
    backgroundColor: CALL.end,
    alignItems: 'center', justifyContent: 'center',
  },
  endBtnNarrow: { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2 },
});
