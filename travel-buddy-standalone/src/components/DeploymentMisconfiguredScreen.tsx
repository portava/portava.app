/**
 * Shown INSTEAD of the app when the build's database and API belong to
 * different deployments (src/lib/deploymentConsistency.ts). The app never
 * starts in that state: a session from one deployment must not be sent to the
 * other. The screen says what is wrong and what to do; it names no secret.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { brand, displayText, fitDisplay } from '../theme/brand.ts';
import { RumaziMark } from './ui/RumaziMark.tsx';

const COLUMN = 560, EDGE = 24;

/** It stands outside the app, so there is no safe area to ask and no page to be in front of: the room above the mark is fixed. */
export function DeploymentMisconfiguredScreen({ problem }: { problem: string }) {
  return (
    <BuildProblem title="This build is misconfigured" longest="misconfigured" problem={problem} testID="deployment-misconfigured">
      Rumazi will not start, so nothing is sent to the wrong place. Please install the correct build, or tell
      the Rumazi team which build you have.
    </BuildProblem>
  );
}

/** A build that cannot be used. `longest` is the word that decides how large the title can be. */
export function BuildProblem({ title, longest, problem, children, testID }: { title: string; longest: string; problem: string; children: React.ReactNode; testID?: string }) {
  const { width, fontScale } = useWindowDimensions();
  const size = fitDisplay([longest], Math.min(width, COLUMN) - 2 * EDGE, 68) / Math.max(1, fontScale);
  return (
    <ScrollView style={s.root} contentContainerStyle={s.column} accessibilityRole="alert" testID={testID}>
      <StatusBar style="light" />
      <RumaziMark size={38} inverse />
      <Text accessibilityRole="header" style={[displayText(size), s.title]}>{title}</Text>
      <Text style={s.problem}>{problem}</Text>
      <Text style={s.body}>{children}</Text>
    </ScrollView>
  );
}

/** Renders `children` only when `problem` is null; otherwise the error screen, and the children never mount. */
export function DeploymentGate({ problem, children }: { problem: string | null; children: React.ReactNode }) {
  if (problem) return <DeploymentMisconfiguredScreen problem={problem} />;
  return <>{children}</>;
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.ink },
  column: { flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingVertical: 72, gap: 18 },
  title: { color: brand.paper, marginTop: 14 },
  problem: { color: brand.paper, fontSize: 19, lineHeight: 28, fontWeight: '600', letterSpacing: -0.35 },
  body: { color: brand.onInk, fontSize: 17, lineHeight: 25, letterSpacing: -0.25 },
});
