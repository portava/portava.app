/**
 * Admin — Create / schedule a new @Portava post.
 *
 * Provides a form with:
 *  - Body text editor (required)
 *  - Category chip picker (13 editorial categories)
 *  - Location fields (city, country)
 *  - Optional media URLs (comma-separated entry)
 *  - Optional datetime picker for scheduling
 *
 * On submit: calls POST /api/admin/portava/posts and navigates back to the list.
 *
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React, { useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View, type ScrollView } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { CalendarClock, Check, ImagePlus, Send, X } from 'lucide-react-native';
import { AdminButton, AdminField, AdminFilters, AdminPage, AdminPanel, AdminScroll, AdminSection, AdminSwitch, adminLook, adminTone } from '../../src/components/admin/AdminKit';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { createOfficialPost } from '../../src/services/officialPosts';
import { useSession } from '../../src/context/SessionContext';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { newPostDestinationOperation } from '../../src/services/postDestinations';
import { useMediaPicker } from '../../src/hooks/useMediaPicker';
import { uploadMedia } from '../../src/services/media';
import { VIDEO_MAX_DURATION_SECONDS } from '../../src/constants/mediaLimits';
import { staffErrorCopy } from '../../src/lib/errorCopy';
import { inOneHour, scheduleHint, scheduleMoment } from '../../src/screens/admin/postSchedule.ts'; import { dayTime } from '../../src/lib/dateTime/dayTime.ts';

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

// ── Main component ────────────────────────────────────────────────────────────

export default function PortavaPostScreen() {
  useRequireAdmin();
  const { userId } = useSession();
  return userId ? <OfficialPostEditor key={userId} ownerId={userId} /> : null;
}

function OfficialPostEditor({ ownerId }: { ownerId: string }) {

  const [content, setContent]         = useState('');
  const [category, setCategory]       = useState<CategoryKey | null>(null);
  const [locationCity, setCity]       = useState('');
  const [locationCountry, setCountry] = useState('');
  const [mediaRaw, setMediaRaw]       = useState('');   // comma-separated URLs
  const [scheduleEnabled, setSchedule] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(inOneHour);
  const [submitting, setSubmitting]   = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const { pickMedia } = useMediaPicker();
  const [uploadedUrls, setUploadedUrls] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const requestOwner = useRef(captureMessagingOwnerRequest());
  const mounted = useRef(true); const busy = useRef(false);
  const intent = useRef<{fingerprint:string;operationId:string}|null>(null);
  useEffect(() => { mounted.current=true; requestOwner.current=captureMessagingOwnerRequest(); return () => { mounted.current=false; requestOwner.current?.invalidate(); }; }, []);
  const current = () => mounted.current && requestOwner.current?.ownerId===ownerId && requestOwner.current.isCurrent();
  const addMedia = async () => {
    if(busy.current || !current()) return;
    busy.current=true; setUploading(true);
    try {
      const picks=await pickMedia({title:'Add official post media',mediaTypes:['images','videos'],allowsMultipleSelection:true,selectionLimit:Math.max(1,10-uploadedUrls.length),videoMaxDuration:VIDEO_MAX_DURATION_SECONDS.postcard});
      if(!picks || !current()) return;
      for(const picked of picks.slice(0,10-uploadedUrls.length)) {
        const result=await uploadMedia({...picked,duration:typeof picked.duration==='number'?picked.duration/1000:null},{surface:'postcard'},requestOwner.current!);
        if(!current()) return;
        if(!result.ok || !result.url) {Alert.alert('Upload failed',staffErrorCopy(result.message, 'Try again.'));break;}
        setUploadedUrls(previous=>[...previous,result.url!]);
      }
    } catch { if(current()) Alert.alert('Upload failed', 'Could not read the selected media. Try again.'); }
    finally { busy.current=false;if(current())setUploading(false); }
  };


  const onSubmit = async () => {
    if (busy.current || !current()) return;
    const body = content.trim();
    if (!body) {
      Alert.alert('Body required', 'Please enter post content before publishing.');
      return;
    }

    let isoScheduled: string | null = null;
    if (scheduleEnabled) {
      isoScheduled = scheduleMoment(scheduledAt);
      if (!isoScheduled) {
        Alert.alert('Invalid date', 'Please enter a valid scheduled date and time.');
        return;
      }
      if (new Date(isoScheduled) <= new Date()) {
        Alert.alert('Date in the past', 'Scheduled time must be in the future.');
        return;
      }
    }

    const externalUrls = mediaRaw
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);

    const mediaUrls = [...uploadedUrls, ...externalUrls];
    if (mediaUrls.length>10) {Alert.alert('Too many files', 'Choose up to 10 photos, videos or external links.');return;}
    const payload = {
      content: body,
      category: category ?? undefined,
      mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
      locationCity:    locationCity.trim() || undefined,
      locationCountry: locationCountry.trim() || undefined,
      scheduledAt:     isoScheduled ?? undefined,
    };
    const fingerprint=JSON.stringify(payload);
    if(intent.current?.fingerprint!==fingerprint) intent.current={fingerprint,operationId:newPostDestinationOperation()};
    busy.current=true;setSubmitting(true);
    const res = await createOfficialPost({...payload,operationId:intent.current.operationId},requestOwner.current!);
    busy.current=false;
    if(!current()) return;
    setSubmitting(false);

    if (!res.ok) {
      Alert.alert('There was a problem', staffErrorCopy(res.error, 'The post was not created.'));
      return;
    }

    Alert.alert(
      isoScheduled ? 'Post scheduled' : 'Post published',
      isoScheduled
        ? `Post will go live on ${dayTime(isoScheduled)}`
        : 'Post saved. Uploaded media remains subject to moderation.',
      [{ text: 'OK', onPress: () => {if(current()) router.replace('/admin/portava-posts' as any);} }],
    );
  };

  const full = uploadedUrls.length>=10;
  return (
    <AdminPage title="New Rumazi post" onBack={() => returnToPreviousScreen('/admin/portava-posts')}>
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

        <AdminSection title="Location" note="Optional">
          <View style={adminLook.fields}>
            <AdminField box={adminLook.fieldHalf} label="City" accessibilityLabel="City (optional)" placeholder="City" value={locationCity} onChangeText={setCity} maxLength={100} />
            <AdminField box={adminLook.fieldHalf} label="Country" accessibilityLabel="Country (optional)" placeholder="Country" value={locationCountry} onChangeText={setCountry} maxLength={100} />
          </View>
        </AdminSection>

        {/* Uploaded media and external references remain distinct in storage. */}
        <AdminSection title="Photos and videos" note="Uploads stay yours. Publishing attaches them to the official post; removing the original later also withdraws it there.">
          <AdminButton large icon={ImagePlus} label={uploading ? 'Uploading…' : 'Add photos or videos'} accessibilityLabel="Add official post media" busy={uploading} disabled={uploading || submitting || full} onPress={() => {void addMedia();}} />
          {uploadedUrls.map((url,index)=><AdminPanel key={url} style={look.file}>
            <View style={look.fileName}><Check size={18} color={adminTone('good')} strokeWidth={2.6} /><Text style={adminLook.bodyStrong}>Uploaded file {index+1}</Text></View>
            <AdminButton icon={X} label="Remove" accessibilityLabel={`Remove uploaded file ${index+1}`} disabled={submitting || uploading} onPress={()=>setUploadedUrls(previous=>previous.filter(value=>value!==url))} />
          </AdminPanel>)}
          <AdminField label="External media links" hint="Optional, separated by commas" accessibilityLabel="External media links (optional, comma-separated)"
            placeholder="https://… , https://…"
            value={mediaRaw}
            onChangeText={setMediaRaw}
            autoCapitalize="none"
            keyboardType="url"
          />
        </AdminSection>

        <AdminSection title="When">
          <AdminPanel>
            <AdminSwitch label="Schedule for later" value={scheduleEnabled} onValueChange={() => setSchedule((v) => !v)} />
            {scheduleEnabled && (
              <AdminField label="Date and time" hint={scheduleHint()}
                placeholder="YYYY-MM-DDTHH:MM" accessibilityLabel="Date and time (your local time zone)"
                value={scheduledAt}
                onChangeText={setScheduledAt}
                autoCapitalize="none"
                keyboardType="default"
              />
            )}
          </AdminPanel>
        </AdminSection>

        <AdminButton large tone="main" icon={scheduleEnabled ? CalendarClock : Send} label={scheduleEnabled ? 'Schedule post' : 'Publish now'}
          accessibilityLabel={scheduleEnabled ? 'Schedule official post' : 'Publish official post'}
          busy={submitting}
          onPress={() => {void onSubmit();}}
          disabled={submitting || uploading}
        />
      </AdminScroll>
    </AdminPage>
  );
}

const look = StyleSheet.create({
  file: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12 },
  fileName: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
});
