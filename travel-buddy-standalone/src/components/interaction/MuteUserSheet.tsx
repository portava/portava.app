import React from 'react';
import { UserQuestionSheet } from './UserQuestionSheet.tsx';

interface Props {
  visible: boolean;
  displayName: string;
  isMuted: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function MuteUserSheet({ displayName, isMuted, ...sheet }: Props) {
  return (
    <UserQuestionSheet
      {...sheet}
      title={`${isMuted ? 'Unmute' : 'Mute'} ${displayName}?`}
      body={isMuted
        ? "You'll start seeing their posts and activity again."
        : "Their posts and activity won't appear in your feeds. They won't know."}
      confirmLabel={isMuted ? 'Unmute' : 'Mute'}
      busyLabel={isMuted ? 'Unmuting…' : 'Muting…'}
    />
  );
}
