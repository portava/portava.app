import React from 'react';
import { UserQuestionSheet } from './UserQuestionSheet.tsx';

interface Props {
  visible: boolean;
  displayName: string;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function BlockUserConfirmSheet({ displayName, ...sheet }: Props) {
  return (
    <UserQuestionSheet
      {...sheet}
      destructive
      title={`Block ${displayName}?`}
      body="They won't be able to find your profile, send you messages, or see your content. They won't be notified."
      confirmLabel="Block"
      busyLabel="Blocking…"
    />
  );
}
