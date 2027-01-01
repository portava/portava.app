/**
 * ProfileViewersSheet — bottom sheet listing users who viewed the current
 * user's profile in the last 7 days.
 * Privacy-opted-out users are already excluded by the API.
 */
import React, { useEffect, useState } from 'react';
import { Eye } from 'lucide-react-native';
import { PeopleSheet } from './ui/PeopleSheet.tsx';
import { fetchProfileViewers, type ProfileViewer } from '../services/postViewers.ts';
import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function ProfileViewersSheet({ visible, onClose }: Props) {
  'use no memo';
  const [viewers, setViewers] = useState<ProfileViewer[]>([]);
  const [loading, setLoading] = useState(false);
  // A read that failed says so: "No profile views" is a claim about the traveler.
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    fetchProfileViewers().then((r) => {
      setViewers(r.ok && r.data ? r.data : []);
      setFailed(!r.ok || !r.data);
      setLoading(false);
    });
  }, [visible, reloadKey]);

  return (
    <PeopleSheet
      visible={visible} onClose={onClose} closeLabel="Close profile viewers" loading={loading}
      title={viewers.length > 0 ? `${viewers.length} profile viewer${viewers.length !== 1 ? 's' : ''}` : 'Profile viewers'}
      subtitle="Last 7 days"
      empty={{ icon: Eye, title: 'No profile views in the last 7 days.' }}
      failure={failed ? { title: "Couldn't load who viewed your profile.", onRetry: () => setReloadKey((k) => k + 1) } : null}
      people={viewers.map((v) => ({ id: v.userId, name: primaryIdentityText(v), handle: handleUnderName(v), avatarUrl: v.avatarUrl, time: fmtTime(v.viewedAt) }))}
    />
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const diff = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
