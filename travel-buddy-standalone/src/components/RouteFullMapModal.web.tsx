/**
 * RouteFullMapModal.web.tsx — web-safe stub.
 * react-native-maps uses codegenNativeComponent (TurboModules) which is not
 * available in react-native-web. Metro picks this file over RouteFullMapModal.tsx
 * when bundling for web.
 */
import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { brand, corner } from '../theme/brand.ts';
import { SheetHead } from './ui/formKit.tsx';
import { RouteStopMark } from './RouteStopMark.tsx';
import type { RouteStop, RouteLeg } from '../services/routePlan.ts';

export interface RouteFullMapModalProps {
  visible: boolean;
  onClose: () => void;
  stops: RouteStop[];
  legs: RouteLeg[];
  userLat?: number | null;
  userLng?: number | null;
}

export function RouteFullMapModal({ visible, onClose, stops }: RouteFullMapModalProps) {
  const next = stops.findIndex((stop) => stop.checkpointStatus === 'pending');
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={s.root}>
        <SheetHead title="Route map" onClose={onClose} />
        <Text style={s.banner}>Full map view is available in the mobile app.</Text>

        <ScrollView contentContainerStyle={s.list}>
          {stops.map((stop, idx) => (
            <View key={stop.id} style={s.row}>
              <RouteStopMark number={idx + 1} status={stop.checkpointStatus} next={idx === next} size="large" />
              <View style={s.rowText}>
                <Text style={s.stopTitle} numberOfLines={2}>{stop.title}</Text>
                {stop.structuredLocation?.address ? (
                  <Text style={s.stopCity} numberOfLines={1}>{stop.structuredLocation.address}</Text>
                ) : null}
              </View>
              {stop.checkpointStatus === 'arrived' || stop.checkpointStatus === 'skipped'
                ? <Text style={s.stopCity}>{stop.checkpointStatus === 'arrived' ? 'Arrived' : 'Skipped'}</Text> : null}
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper, paddingTop: 24, width: '100%', maxWidth: 720, alignSelf: 'center' },
  banner: { marginHorizontal: 20, borderRadius: corner.ticket, backgroundColor: brand.soft, padding: 18, fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  list: { paddingHorizontal: 20, paddingVertical: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 74, borderBottomWidth: 1, borderBottomColor: brand.line },
  rowText: { flex: 1, gap: 2 },
  stopTitle: { fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  stopCity: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
});
