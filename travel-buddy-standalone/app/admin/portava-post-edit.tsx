/**
 * Admin — Edit an existing @Portava post.
 *
 * Prefilled from the list via `postJson` route param (JSON-serialised PortavaPost).
 * Allows changing:
 *   - Body text (always)
 *   - Category (always)
 *   - Schedule (only for pending_delay / scheduled posts)
 *
 * Published posts show a read-only schedule notice instead of the toggle.
 *
 * On save: calls PATCH /api/admin/portava/posts/:id and navigates back.
 *
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React, { useRef, useState } from 'react';
import { Alert, type ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Save } from 'lucide-react-native';
import { AdminButton, AdminEmpty, AdminField, AdminFilters, AdminNotice, AdminPage, AdminPanel, AdminScroll, AdminSection, AdminSwitch } from '../../src/components/admin/AdminKit';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { adminPatch } from '../../src/services/adminApi';
import { staffErrorCopy } from '../../src/lib/errorCopy';
import { scheduleHint, scheduleMoment, scheduleText } from '../../src/screens/admin/postSchedule.ts';

// ── Category definitions ───────────────────────────────────────────────────────

const CATEGORIES = [
  { key: 'hidden_gem',           label: 'Hidden gem' },
  { key: 'inspiration',          label: 'Inspiration' },
  { key: 'festival',             label: 'Festival' },
  { key: 'restaurant',           label: 'Restaurant' },
  { key: 'beach_resort',         label: 'Beach resort' },
  { key: 'nightlife',            label: 'Nightlife' },
  { key: 'neighborhood',         label: 'Neighborhood' },
  { key: 'trending_destination', label: 'Trending destination' },
  { key: 'travel_tip',           label: 'Travel tip' },
  { key: 'hotel',                label: 'Hotel' },
  { key: 'featured_creator',     label: 'Featured creator' },
  { key: 'destination_of_week',  label: 'Destination of the week' },
  { key: 'community_spotlight',  label: 'Community spotlight' },
] as const;

type CategoryKey = (typeof CATEGORIES)[number]['key'];

// ── Types ──────────────────────────────────────────────────────────────────────

interface PortavaPost {
  id: string;
  content: string;
  category: string | null;
  postStatus: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  visibility: string;
  mediaUrls: string[];
  locationCity: string | null;
  locationCountry: string | null;
  status: string;
  createdAt: string;
  updatedAt: string | null;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function PortavaPostEditScreen() {
  useRequireAdmin();

  const params = useLocalSearchParams<{ postJson: string }>();

  // Parse the serialised post passed from the list screen
  const post: PortavaPost | null = (() => {
    try {
      return params.postJson ? JSON.parse(params.postJson) : null;
    } catch {
      return null;
    }
  })();

  const isScheduled = post?.postStatus === 'pending_delay';

  const [content, setContent]       = useState(post?.content ?? '');
  const [category, setCategory]     = useState<CategoryKey | null>(
    (post?.category as CategoryKey | null) ?? null,
  );
  const [scheduleEnabled, setSchedule] = useState(isScheduled);
  const [openedAt] = useState(() => scheduleText(post?.scheduledAt)); // what the field held when the page opened
  const [scheduledAt, setScheduledAt]  = useState(openedAt);
  const [submitting, setSubmitting]    = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const back = () => returnToPreviousScreen('/admin/portava-posts');
  if (!post) {
    return (
      <AdminPage title="Edit Rumazi post" onBack={back}>
        <AdminEmpty message="Post data unavailable" detail="Please go back and try again."><AdminButton tone="primary" label="Go back" onPress={back} /></AdminEmpty>
      </AdminPage>
    );
  }

  const onSave = async () => {
    const body = content.trim();
    if (!body) {
      Alert.alert('Body required', 'Please enter post content before saving.');
      return;
    }

    // Build patch payload — only include fields that may change
    const patch: Record<string, unknown> = {
      content: body,
      category: category ?? null,
    };

    // Scheduling — only allowed on scheduled posts
    if (isScheduled) {
      if (scheduleEnabled && openedAt && scheduledAt.trim() === openedAt) {
        // The time was not changed, so it is not sent and the server keeps the moment that it has. The field could not
        // give it back exactly: it holds no seconds, and in autumn one hour comes twice.
      } else if (scheduleEnabled) {
        const isoScheduled = scheduleMoment(scheduledAt);
        if (!isoScheduled) {
          Alert.alert('Invalid date', 'Please enter a valid scheduled date and time.');
          return;
        }
        if (new Date(isoScheduled) <= new Date()) {
          Alert.alert('Date in the past', 'Scheduled time must be in the future.');
          return;
        }
        patch.scheduledAt = isoScheduled;
      } else {
        // Toggle turned off → publish immediately
        patch.scheduledAt = null;
      }
    }

    setSubmitting(true);
    const res = await adminPatch<{ post: PortavaPost }>(
      `/api/admin/portava/posts/${post.id}`,
      patch,
    );
    setSubmitting(false);

    if (!res.ok) {
      Alert.alert(res.uncertain ? 'No reply yet' : 'There was a problem', staffErrorCopy(res.error, 'The post was not saved.'));
      return;
    }

    Alert.alert(
      'Saved',
      'The post has been updated.',
      [{ text: 'OK', onPress: () => router.replace('/admin/portava-posts' as any) }],
    );
  };

  return (
    <AdminPage title="Edit Rumazi post" subtitle={post.postStatus === 'published' ? 'This post is live' : undefined} onBack={back}>
      <AdminScroll ref={scrollRef}>
        <AdminField label="Post body" hint={`Required. ${content.length} / 3000`}
          multiline
          numberOfLines={6}
          placeholder="Write your curated travel content here…"
          value={content}
          onChangeText={setContent}
          maxLength={3000}
        />

        <AdminSection title="Category">
          <AdminFilters wrap choices={CATEGORIES} value={category ?? undefined} onChange={(key) => setCategory((prev) => prev === key ? null : key)} />
        </AdminSection>

        {/* Scheduling — only for scheduled posts */}
        <AdminSection title="When">
          {isScheduled ? (
            <AdminPanel>
              <AdminSwitch label="Schedule for later" value={scheduleEnabled} onValueChange={() => setSchedule((v) => !v)} />
              {scheduleEnabled ? (
                <AdminField label="Date and time" hint={scheduleHint()}
                  placeholder="YYYY-MM-DDTHH:MM" accessibilityLabel="Date and time (your local time zone)"
                  value={scheduledAt}
                  onChangeText={setScheduledAt}
                  autoCapitalize="none"
                  keyboardType="default"
                />
              ) : (
                <AdminNotice tone="stop">Turning off the schedule will publish this post immediately.</AdminNotice>
              )}
            </AdminPanel>
          ) : (
            <AdminNotice>Scheduling is not available for published posts. Only body and category can be edited.</AdminNotice>
          )}
        </AdminSection>

        <AdminButton large tone="main" icon={Save} label="Save changes" busy={submitting} onPress={onSave} disabled={submitting} />
      </AdminScroll>
    </AdminPage>
  );
}
