import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BrowserFrame } from '../../src/components/browser/BrowserFrame.tsx';

const sampleOrigin = 'https://banyantable.example';
const source = { title: 'Da Nang days', subtitle: 'Dinner plans' };
const pageDetails = {
  menu: { url: `${sampleOrigin}/menu`, title: 'Banyan Table · Sample menu' },
  reservation: { url: `${sampleOrigin}/reservation`, title: 'Banyan Table · Sample reservation' },
};

function SampleTrip({ openBrowser, notice, simulatedCall, setSimulatedCall }) {
  const [draft, setDraft] = useState('Dinner by the river after our walk.');
  return (
    <ScrollView style={s.trip} contentContainerStyle={s.tripContent} keyboardShouldPersistTaps="handled">
      <View style={s.tripTop}>
        <Text style={s.brand}>rumazi</Text>
        <Text style={s.previewPill}>LOCAL PREVIEW</Text>
      </View>
      <Text style={s.eyebrow}>SAMPLE TRIP</Text>
      <Text style={s.tripTitle}>Da Nang days</Text>
      <Text style={s.tripSubtitle}>Dinner plans</Text>
      <View style={s.tripCard}>
        <Text style={s.cardEyebrow}>A PLACE TO EXPLORE</Text>
        <Text style={s.cardTitle}>Banyan Table</Text>
        <Text style={s.cardBody}>An illustrative restaurant website for trying the browser. The address is a sample and no reservation will be sent.</Text>
        <Pressable accessibilityRole="button" onPress={openBrowser} style={({ pressed }) => [s.openButton, pressed && s.pressed]}>
          <Text style={s.openLabel}>Open sample restaurant</Text>
        </Pressable>
      </View>
      <Text style={s.fieldLabel}>Trip draft</Text>
      <Text style={s.fieldHelp}>This trip stays mounted beneath the browser. Edit this draft, open the website, then close it to check that your words are still here.</Text>
      <TextInput
        testID="preview-trip-draft"
        accessibilityLabel="Trip draft"
        value={draft}
        onChangeText={setDraft}
        multiline
        style={s.tripDraft}
      />
      <View style={s.callSetting}>
        <View style={s.callSettingText}>
          <Text style={s.fieldLabel}>Show a sample call</Text>
          <Text style={s.fieldHelp}>Tests the Return to call control. No live call or audio is connected.</Text>
        </View>
        <Switch accessibilityLabel="Show a sample minimized call" value={simulatedCall} onValueChange={setSimulatedCall} trackColor={{ false: '#4c5541', true: '#b59b5e' }} thumbColor="#faf9f6" />
      </View>
      {notice ? <Text accessibilityLiveRegion="polite" style={s.tripNotice}>{notice}</Text> : null}
      <Text style={s.previewFootnote}>Development fixture only. It does not read or write Rumazi accounts, trips, messages, or bookings.</Text>
    </ScrollView>
  );
}

function Preview() {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const [tripNotice, setTripNotice] = useState(null);
  const [page, setPage] = useState('menu');
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState({ back: false, forward: false });
  const [simulatedCall, setSimulatedCall] = useState(false);
  const iframe = useRef(null);
  const shareAnchor = useRef(null);

  useEffect(() => {
    const receive = event => {
      if (event.source !== iframe.current?.contentWindow || event.origin !== window.location.origin) return;
      const message = event.data;
      if (message?.type !== 'rumazi.preview.restaurant.navigation' || !pageDetails[message.page]) return;
      setPage(message.page);
      setHistory({ back: message.canGoBack === true, forward: message.canGoForward === true });
      setLoading(false);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  const openBrowser = useCallback(() => {
    setPage('menu');
    setHistory({ back: false, forward: false });
    setExpanded(false);
    setMenuOpen(false);
    setNotice(null);
    setLoading(true);
    setOpen(true);
  }, []);

  const command = action => iframe.current?.contentWindow?.postMessage({ type: 'rumazi.preview.restaurant.command', action }, window.location.origin);
  const details = pageDetails[page];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details.url);
      setNotice('Sample link copied.');
    } catch {
      setNotice('Clipboard unavailable here. Select the full address in Browser options.');
    }
  };

  return (
    <View style={s.screen}>
      <SampleTrip openBrowser={openBrowser} notice={tripNotice} simulatedCall={simulatedCall} setSimulatedCall={setSimulatedCall} />
      {open ? (
        <View style={s.browserLayer} testID="preview-browser-layer">
          <BrowserFrame
            source={source}
            url={details.url}
            title={details.title}
            loading={loading}
            progress={loading ? 0 : 1}
            canGoBack={history.back}
            canGoForward={history.forward}
            expanded={expanded}
            onExpandedChange={setExpanded}
            menuOpen={menuOpen}
            onMenuChange={setMenuOpen}
            onClose={() => { setOpen(false); setMenuOpen(false); }}
            onBack={() => command('back')}
            onForward={() => command('forward')}
            onReload={() => {
              if (loading) {
                iframe.current?.contentWindow?.stop();
                setLoading(false);
                setNotice('Loading stopped in the preview.');
              } else {
                setLoading(true);
                if (iframe.current) iframe.current.src = `/restaurant.html#${page}`;
              }
            }}
            onShare={() => setNotice('Preview only: native sharing opens on a device.')}
            onCopy={copy}
            onExternal={() => setNotice('This is a sample address. No external website was opened.')}
            notice={notice}
            onDismissNotice={() => setNotice(null)}
            onReturnToCall={simulatedCall ? () => {
              setOpen(false);
              setMenuOpen(false);
              setTripNotice('Sample call selected. No live call is connected.');
            } : undefined}
            shareAnchorRef={shareAnchor}
          >
            <iframe
              ref={iframe}
              title="Banyan Table sample restaurant website"
              src="/restaurant.html#menu"
              onLoad={() => setLoading(false)}
              style={{ flex: 1, minHeight: 0 }}
            />
          </BrowserFrame>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0f110d' },
  browserLayer: { ...StyleSheet.absoluteFillObject, zIndex: 10 },
  trip: { flex: 1, backgroundColor: '#f6f1e5' },
  tripContent: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 24, paddingBottom: 40 },
  tripTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 42, gap: 16 },
  brand: { fontSize: 23, fontWeight: '800', letterSpacing: -0.7, color: '#252c1c' },
  previewPill: { fontSize: 10, fontWeight: '700', letterSpacing: 1, color: '#566044', borderWidth: 1, borderColor: '#c4c8b6', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.5, color: '#70745f', marginBottom: 10 },
  tripTitle: { fontSize: 40, lineHeight: 44, fontWeight: '800', letterSpacing: -1.2, color: '#202719' },
  tripSubtitle: { fontSize: 18, lineHeight: 26, color: '#727759', marginTop: 8, marginBottom: 28 },
  tripCard: { backgroundColor: '#fffdf7', padding: 22, borderRadius: 20, borderWidth: 1, borderColor: '#e0ddce', marginBottom: 28 },
  cardEyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2, color: '#787c67' },
  cardTitle: { fontSize: 25, lineHeight: 30, fontWeight: '700', color: '#252c1c', marginTop: 10 },
  cardBody: { fontSize: 15, lineHeight: 23, color: '#646b56', marginTop: 10 },
  openButton: { minHeight: 50, justifyContent: 'center', alignItems: 'center', backgroundColor: '#29321d', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, marginTop: 20 },
  openLabel: { fontSize: 15, lineHeight: 22, fontWeight: '700', color: '#faf9f6' },
  fieldLabel: { fontSize: 16, lineHeight: 23, fontWeight: '700', color: '#252c1c' },
  fieldHelp: { fontSize: 14, lineHeight: 21, color: '#6c725d', marginTop: 6 },
  tripDraft: { minHeight: 112, padding: 16, borderWidth: 1, borderColor: '#babfa8', borderRadius: 12, backgroundColor: '#fffdf7', fontSize: 16, lineHeight: 24, color: '#252c1c', textAlignVertical: 'top', marginTop: 14 },
  callSetting: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 28, paddingTop: 22, borderTopWidth: 1, borderTopColor: '#dedfcf' },
  callSettingText: { flex: 1 },
  tripNotice: { backgroundColor: '#ebe3c8', color: '#353d24', padding: 16, borderRadius: 12, marginTop: 20, fontSize: 14, lineHeight: 22 },
  previewFootnote: { fontSize: 12, lineHeight: 19, color: '#777d68', marginTop: 28 },
  pressed: { opacity: 0.72 },
});

createRoot(document.getElementById('root')).render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <Preview />
  </SafeAreaProvider>,
);
