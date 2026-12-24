import React from 'react';
import { SafeAreaView, type SafeAreaViewProps } from 'react-native-safe-area-context';
import { FrontStatusBar } from './FrontStatusBar.tsx';

/** A page on a dark ground: the space around its content, and a light clock above it while the page is in front. */
export function DarkPage({ children, ...area }: SafeAreaViewProps) {
  return <SafeAreaView {...area}><FrontStatusBar style="light" />{children}</SafeAreaView>;
}
