/**
 * HighlightViewersSheet — bottom sheet listing who viewed a highlight.
 * Only rendered/fetched when the current user is the highlight owner.
 */
import React, { useEffect, useState } from 'react';
import { Eye } from 'lucide-react-native';
import { PeopleSheet } from './ui/PeopleSheet.tsx';
import { ActionStampIcon } from './ui/ActionRowIcon.tsx';
import { brand } from '../theme/brand.ts';
import { fetchHighlightViewers, type HighlightViewer } from '../services/highlights.ts';
import { primaryIdentityText } from '../lib/displayIdentity.ts';

interface Props {
  visible: boolean;
  highlightId: string;
  onClose: () => void;
}

export function HighlightViewersSheet({ visible, highlightId, onClose }: Props) {
  'use no memo';
  const [viewers, setViewers] = useState<HighlightViewer[]>([]);
  const [loading, setLoading] = useState(false);
  // §28.11. A failed read used to render "0 viewers" and "No views yet." —
  // a claim about who has seen the owner's Highlight, made from a request that
  // failed. It is now an error with a retry.
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!visible || !highlightId) return;
    // The owner can open this sheet, close it, advance to the next Highlight
    // and open it again before the first read lands. Without this guard the
    // late answer for the PREVIOUS Highlight overwrote the current one's list.
    let stale = false;
    setLoading(true);
    setFailed(false);
    setViewers([]);
    fetchHighlightViewers(highlightId).then((r) => {
      if (stale) return;
      if (r.ok && r.data) setViewers(r.data);
      else setFailed(true);
      setLoading(false);
    });
    return () => { stale = true; };
  }, [visible, highlightId, reloadKey]);

  return (
    <PeopleSheet
      visible={visible} onClose={onClose} closeLabel="Close viewers" loading={loading}
      title={failed ? 'Viewers' : `${viewers.length} viewer${viewers.length !== 1 ? 's' : ''}`}
      empty={{ icon: Eye, title: 'No views yet.' }}
      failure={failed ? { title: 'Couldn\u2019t load who viewed this.', onRetry: () => setReloadKey((k) => k + 1), testID: 'highlight-viewers-error', retryTestID: 'highlight-viewers-retry' } : null}
      people={viewers.map((v) => ({
        id: v.userId, name: primaryIdentityText(v), avatarUrl: v.avatarUrl, time: fmtTime(v.viewedAt),
        mark: v.likedByMe ? <ActionStampIcon active color={brand.strong} /> : undefined,
      }))}
    />
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const now = Date.now();
  const diff = Math.floor((now - d.getTime()) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
