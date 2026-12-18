import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { X } from 'lucide-react-native';
import { labelFor, Fancy } from 'some-private-package';

/** The label is computed by code the checker cannot read. It may be empty, so no claim is made that it is missing. */
export const ComputedLabel = ({ kind, go }: any) => <Pressable onPress={go} accessibilityRole="button" accessibilityLabel={labelFor(kind)}><X /></Pressable>;
/** Props arrive from outside. */
export const SpreadProps = ({ go, extra }: any) => <Pressable onPress={go} {...extra}><X /></Pressable>;
/** A package component nobody can trace. */
export const UnknownWrapper = ({ go }: any) => <Fancy onPress={go}><X /></Fancy>;
export const UsesDynamic = (p: any) => <View><Text>x</Text><ComputedLabel kind={p.k} go={p.go} /><SpreadProps go={p.go} extra={p.extra} /><UnknownWrapper go={p.go} /></View>;
/** Loaded late to break an import cycle, as PostTakeover does in the app. */
export const LoadsLate = ({ go }: any) => { const { LatePanel } = require('./late') as typeof import('./late'); return <LatePanel go={go} />; };
const SHOW_LOCK = false;
export const LockRow = ({ go, on }: any) => <View>{SHOW_LOCK && on && <Pressable onPress={go}><X /></Pressable>}</View>;
