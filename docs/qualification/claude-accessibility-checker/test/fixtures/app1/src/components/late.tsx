import React from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
export const LatePanel = ({ go }: any) => <Pressable onPress={go} accessibilityRole="button"><X /></Pressable>;
