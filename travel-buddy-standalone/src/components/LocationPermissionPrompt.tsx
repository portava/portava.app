/**
 * LocationPermissionPrompt — bottom-sheet shown when location is needed
 * but not yet granted. Non-blocking: the user can dismiss or choose a city.
 */
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView, useWindowDimensions,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { MapPin, Navigation, X } from 'lucide-react-native';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, fitDisplay, voice, displayWidth } from '../theme/brand.ts';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { TiltHeading } from './ui/TiltHeading.tsx';
import { useLocationContext } from '../context/LocationContext.tsx';

export function LocationPermissionPrompt() {
  const {
    showPermissionPrompt,
    locationState,
    requestLocation,
    dismissPermissionPrompt,
    openCityPicker,
    isLoading,
  } = useLocationContext();

  const { width, height, fontScale } = useWindowDimensions();

  if (!showPermissionPrompt) return null;

  const isDenied = locationState.permissionStatus === 'denied';
  const [lead, accent] = isDenied ? ['Location is', 'off'] : ['Turn on', 'location'];
  const size = Math.round(Math.min(fitDisplay([lead, accent], Math.min(width, SHEET) - 56, 64) / Math.max(1, Math.min(fontScale, 1.35)), (Math.min(width, SHEET) - 56) / displayWidth(accent) / Math.max(1, fontScale))); // with larger text the word that hangs stays on its line
  // On a wide window the sheet is a card in the middle of it.
  const wide = width >= 768;

  return (
    <Modal
      visible={showPermissionPrompt}
      transparent
      animationType="slide"
      onRequestClose={dismissPermissionPrompt}
    >
      <Pressable accessible={false} style={[s.overlay, wide && s.overlayWide]} onPress={dismissPermissionPrompt}>
        <Pressable accessible={false} style={[s.sheet, wide && s.sheetWide]} onPress={(e) => e.stopPropagation()}>
          <ScrollView showsVerticalScrollIndicator={false}>
          <CityPhoto scene="friends" shade="hero" width={1000} height={760} style={[s.photo, { minHeight: Math.min(320, height * 0.38) }]}>
            <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} />
            {/* Close */}
            <Pressable accessibilityRole="button" accessibilityLabel="Close location options" style={({ pressed }) => [s.closeBtn, pressed && s.pressed]} onPress={dismissPermissionPrompt}>
              <X size={21} strokeWidth={2.3} color={brand.paper} />
            </Pressable>
          </CityPhoto>

          <View style={s.content}>
          <Text style={s.body}>
            {isDenied
              ? 'You can still use Rumazi by choosing a city manually.'
              : 'Unlock nearby travelers, stamps, postcards, and local discovery.'}
          </Text>

          {/* Why the last attempt failed (timeout, no signal, permission) — it used to fail silently back to the button. */}
          {!isLoading && locationState.userMessage ? (
            <Text style={s.failure} accessibilityRole="alert">{locationState.userMessage}</Text>
          ) : null}

          {/* Buttons */}
          <View style={s.actions}>
            {!isDenied && (
              <Pressable
                style={({ pressed }) => [s.btn, s.btnPrimary, isLoading && s.btnDisabled, pressed && s.pressed]}
                accessibilityRole="button" accessibilityLabel="Enable Location"
                accessibilityState={{busy:isLoading,disabled:isLoading}}
                onPress={requestLocation}
                disabled={isLoading}
              >
                <Navigation size={19} strokeWidth={2.3} color={brand.ink} />
                <Text style={s.btnPrimaryText}>
                  {isLoading ? 'Detecting…' : 'Enable Location'}
                </Text>
              </Pressable>
            )}

            {/* With location switched off this is the way in, so it takes the orange. */}
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.btn, isDenied ? s.btnPrimary : s.btnQuiet, pressed && s.pressed]} onPress={openCityPicker}>
              <MapPin size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={s.btnPrimaryText}>Choose City Manually</Text>
            </Pressable>

            <Pressable accessibilityRole="button" style={s.notNow} onPress={dismissPermissionPrompt}>
              <Text style={s.notNowText}>Not Now</Text>
            </Pressable>
          </View>
          </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** The widest the sheet gets. */
const SHEET = 520;

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.62)', justifyContent: 'flex-end', alignItems: 'center' },
  overlayWide: { justifyContent: 'center', padding: 24 },
  sheet: { width: '100%', maxWidth: SHEET, maxHeight: '94%', overflow: 'hidden', backgroundColor: brand.paper, borderTopLeftRadius: corner.card + 8, borderTopRightRadius: corner.card + 8 },
  sheetWide: { borderRadius: corner.card + 8 },
  photo: { justifyContent: 'flex-end', paddingHorizontal: 24, paddingTop: 76, paddingBottom: 18 },
  closeBtn: { position: 'absolute', top: 16, right: 16, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.5)' },
  content: { gap: 18, paddingHorizontal: 24, paddingTop: 22, paddingBottom: 26 },
  body: { fontSize: 18, lineHeight: 26, fontWeight: '500', letterSpacing: -0.35, color: brand.ink },
  failure: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, borderRadius: corner.ticket, overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: brand.tint },
  actions: { gap: 10 },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 14 },
  btnPrimary: { backgroundColor: brand.orange },
  btnPrimaryText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1 },
  btnQuiet: { backgroundColor: brand.soft },
  btnDisabled: { opacity: 0.6 },
  notNow: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  notNowText: { ...voice.button, color: brand.secondary },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
