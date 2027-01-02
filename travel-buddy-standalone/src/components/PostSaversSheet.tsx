/**
 * PostSaversSheet — bottom sheet listing users who saved a post or gem.
 * Only rendered/fetched when the current user is the post author.
 * Privacy-opted-out users are already excluded by the API.
 */
import React, { useEffect, useState } from 'react';
import { Bookmark } from 'lucide-react-native';
import { PeopleSheet } from './ui/PeopleSheet.tsx';
import { fetchPostSavers, type PostSaver } from '../services/postViewers.ts';
import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts';

interface Props {
  visible: boolean;
  postId: string;
  onClose: () => void;
}

export function PostSaversSheet({ visible, postId, onClose }: Props) {
  'use no memo';
  const [savers, setSavers] = useState<PostSaver[]>([]);
  const [loading, setLoading] = useState(false);
  // A read that failed says so: "No saves yet." is a claim about the post.
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!visible || !postId) return;
    setLoading(true);
    fetchPostSavers(postId).then((r) => {
      setSavers(r.ok && r.data ? r.data : []);
      setFailed(!r.ok || !r.data);
      setLoading(false);
    });
  }, [visible, postId, reloadKey]);

  return (
    <PeopleSheet
      visible={visible} onClose={onClose} closeLabel="Close post savers" loading={loading}
      title={savers.length > 0 ? `Saved by ${savers.length}` : 'Saved by'}
      empty={{ icon: Bookmark, title: 'No saves yet.' }}
      failure={failed ? { title: "Couldn't load who saved this.", onRetry: () => setReloadKey((k) => k + 1) } : null}
      people={savers.map((sv) => ({ id: sv.userId, name: primaryIdentityText(sv), handle: handleUnderName(sv), avatarUrl: sv.avatarUrl, time: fmtTime(sv.savedAt) }))}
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
