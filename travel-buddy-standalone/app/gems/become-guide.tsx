/**
 * Become a Local Guide — the application form for POST /api/hidden-gems/guides/apply.
 *
 * The apply route, the admin review queue (app/admin/local-guides.tsx) and the
 * guide profile (app/gems/guide.tsx) all existed, but nothing in the app called
 * the route, so nobody could ever apply. PRODUCT CALL (2026-11-04): open
 * applications to every signed-in traveller, keep the admin review as the gate.
 *
 * Route: /gems/become-guide. Entry points: the Hidden Gems screen and Explore
 * Portava, both shown only while `local_guides_enabled` is on.
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { BadgeCheck, CirclePause, Clock, LogIn, type LucideIcon } from 'lucide-react-native';
import { Field, FormPage, GoOn } from '../../src/components/place/FormPage.tsx'; import { FieldInput, field } from '../../src/components/ui/formKit.tsx';
import { PhotoPageLoading, PillButton, Words } from '../../src/components/place/PhotoPage.tsx'; import { PageProblem } from '../../src/components/place/PageProblem.tsx';
import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { applyForGuide, getGuideProfile } from '../../src/services/hiddenGems';
import { useSession } from '../../src/context/SessionContext'; import { brand } from '../../src/theme/brand.ts';
import {
  MAX_GUIDE_BIO,
  MAX_GUIDE_CITIES,
  guideApplicationOutcome,
  guideApplyErrorCopy,
  parseCityList,
  type GuideApplicationOutcome,
} from '../../src/lib/gems/guideApplication.ts';

export default function BecomeGuideScreen() {
  const router = useRouter();
  const { userId } = useSession();

  const [checking, setChecking] = useState(true);
  const [outcome, setOutcome] = useState<GuideApplicationOutcome | null>(null);
  const [citiesText, setCitiesText] = useState('');
  const [bio, setBio] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An active guide is told so instead of being shown the form. (The public
  // profile read answers only for ACTIVE guides; a pending applicant finds out
  // on submit, which the route answers idempotently with their application. The
  // same holds when the profile could not be read.)
  useEffect(() => {
    let alive = true;
    if (!userId) { setChecking(false); return; }
    getGuideProfile(userId).then((g) => {
      if (!alive) return;
      if (g?.status === 'active') setOutcome('active');
      setChecking(false);
    }).catch(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [userId]);

  const cities = parseCityList(citiesText);
  const canSend = cities.length > 0 && !sending;

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const res = await applyForGuide(bio.trim() || undefined, cities);
      setOutcome(guideApplicationOutcome((res.guide as any)?.status));
    } catch (e: any) {
      setError(guideApplyErrorCopy(e?.code));
    } finally {
      setSending(false);
    }
  };

  const back = () => returnToPreviousScreen('/gems');

  if (checking) return <PhotoPageLoading onBack={back} share={0.4} name="Become a Local Guide" />;
  if (!userId) return <PageProblem name="Become a Local Guide" icon={LogIn} words="Sign in to apply." onBack={back} />;

  if (outcome) {
    const { icon: Icon, title, body }: { icon: LucideIcon; title: string; body: string } = {
      active: { icon: BadgeCheck, title: "You're a Local Guide", body: 'Your gems carry the guide badge, and your profile lists the cities you know.' },
      pending: { icon: Clock, title: 'Application sent', body: 'A Rumazi reviewer looks at every application. Keep adding gems in the meantime; they count toward your guide level.' },
      paused: { icon: CirclePause, title: 'Your guide profile is paused', body: 'Your Local Guide profile is not active right now, so it is not shown to travelers. A Rumazi reviewer can make it active again.' },
    }[outcome];
    return (
      <FormPage title={title} onBack={back}>
        <View style={s.done} testID={`guide-apply-${outcome}`}>
          <View style={s.mark}>
            <View style={StyleSheet.absoluteFill}><TicketShape width={140} height={98} tilted /></View>
            <View><Icon size={48} strokeWidth={2.1} color={brand.ink} /></View>
          </View>
          <Words>{body}</Words>
          {outcome === 'active'
            ? <PillButton tone="ink" label="View your guide profile" onPress={() => router.replace(`/gems/guide?userId=${userId}` as any)} />
            : <PillButton tone="ink" label="Add a gem" onPress={() => router.replace('/gems/submit')} />}
        </View>
      </FormPage>
    );
  }

  return (
    <FormPage
      title="Become a Local Guide" onBack={back}
      intro="Local Guides are travelers who know a city well. Their gems carry a guide badge, and their profile shows the cities they know. A Rumazi reviewer looks at every application."
      foot={<GoOn label="Send application" onPress={submit} disabled={!canSend} busy={sending} />}
    >
      <Field label="Cities you know well" hint={`Separate cities with commas, up to ${MAX_GUIDE_CITIES}.${cities.length > 0 ? ` ${cities.length} added.` : ''}`}>
        <FieldInput
          value={citiesText}
          onChangeText={setCitiesText}
          placeholder="Cebu, Manila"
          autoCapitalize="words"
          accessibilityLabel="Cities you know well"
        />
      </Field>
      <Field label="About you" note="optional" hint={`${bio.length} / ${MAX_GUIDE_BIO}`}>
        <FieldInput
          value={bio}
          onChangeText={(v) => setBio(v.slice(0, MAX_GUIDE_BIO))}
          placeholder="How do you know these places? What do you like to recommend?"
          multiline
          accessibilityLabel="About you"
        />
      </Field>
      {error ? <Text style={[field.error, s.error]} accessibilityRole="alert">{error}</Text> : null}
    </FormPage>
  );
}

const s = StyleSheet.create({
  done: { gap: 24, marginTop: 34 },
  mark: { width: 140, height: 98, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  error: { marginTop: 18 },
});
