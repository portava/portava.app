/**
 * ProfileSkeleton — skeleton placeholder for ProfileCard.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { FACE } from '../profile/PersonRow.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';

export function ProfileSkeleton() {
  return (
    <View style={styles.card}>
      <ShimmerBox width={FACE} height={FACE} borderRadius={FACE / 2} />
      <View style={styles.info}>
        <ShimmerBox height={17} width="62%" borderRadius={9} />
        <ShimmerBox height={12} width="42%" borderRadius={6} />
      </View>
      <ShimmerBox width={88} height={46} borderRadius={23} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', minHeight: 88, gap: 14, paddingHorizontal: 20, paddingVertical: 12 },
  info: { flex: 1, gap: 9 },
});
