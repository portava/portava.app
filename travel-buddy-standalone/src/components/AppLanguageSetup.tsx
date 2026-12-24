import { useEffect } from 'react';
import { useCallState } from '../context/CallContext.tsx';
import { useSession } from '../context/SessionContext.tsx';
import { onOwnRestart } from '../i18n/ownRestart.ts';
import { keepAppLanguageInProfile } from '../services/appLanguageProfile.ts';
import { recordingsOfThisRun } from '../services/recordingsOfThisRun.ts';

/** Mounted once at the root, behind the account and age gates. Shows nothing. */
export function AppLanguageSetup(): null {
  const { userId, sessionRevision } = useSession();
  useEffect(() => (userId ? keepAppLanguageInProfile() : undefined), [userId, sessionRevision]);
  const inCall = useCallState().phase !== 'idle';
  useEffect(() => onOwnRestart({ busy: () => inCall || recordingsOfThisRun() }), [inCall]);
  return null;
}
