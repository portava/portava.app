import React from 'react';
import { View, Text } from 'react-native';
import { MessageCircle } from 'lucide-react-native';
import { PostActionGroup } from '../../src/components/PostActionRow.tsx';
import { PortavaSheet } from '../../src/components/ui/PortavaSheet.tsx';
import { VoiceMessagePlayer } from '../../src/features/telegraph/voice/VoiceMessagePlayer.tsx';
/** Harness written for this check. The three components above are unedited copies from the app. */
export default function Harness(p: any) {
  return (
    <View>
      <PostActionGroup icon={<MessageCircle size={20} />} accessibilityLabel="Comment" onPress={p.go} disabled={p.off} />
      <PortavaSheet visible={p.open} onClose={p.close} accessibilityLabel="Options"><Text>Options</Text></PortavaSheet>
      <VoiceMessagePlayer {...p.voice} />
    </View>
  );
}
