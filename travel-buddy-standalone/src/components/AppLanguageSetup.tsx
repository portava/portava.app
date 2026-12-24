import { useEffect } from 'react';
import { useSession } from '../context/SessionContext.tsx';
import { keepAppLanguageInProfile } from '../services/appLanguageProfile.ts';

/** Mounted once at the root, behind the account and age gates. Shows nothing. */
export function AppLanguageSetup(): null {
  const { userId, sessionRevision } = useSession();
  useEffect(() => (userId ? keepAppLanguageInProfile() : undefined), [userId, sessionRevision]);
  return null;
}
