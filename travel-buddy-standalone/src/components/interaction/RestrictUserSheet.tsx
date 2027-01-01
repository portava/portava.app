import React from 'react';
import { UserQuestionSheet } from './UserQuestionSheet.tsx';

interface Props {
  visible: boolean;
  displayName: string;
  isRestricted: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
  loading?: boolean;
  failed?: boolean;
}

export function RestrictUserSheet({ displayName, isRestricted, ...sheet }: Props) {
  return (
    <UserQuestionSheet
      {...sheet}
      title={`${isRestricted ? 'Unrestrict' : 'Restrict'} ${displayName}?`}
      body={isRestricted
        ? 'Their interactions with you will be visible to others again.'
        : "Their comments and messages will be hidden from others. They won't know they're restricted."}
      confirmLabel={isRestricted ? 'Unrestrict' : 'Restrict'}
      busyLabel={isRestricted ? 'Unrestricting…' : 'Restricting…'}
    />
  );
}
