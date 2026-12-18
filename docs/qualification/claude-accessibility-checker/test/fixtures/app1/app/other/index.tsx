import React from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
/** Outside the ten areas. */
export default function Other({ go }: any) { return <Pressable onPress={go}><X /></Pressable>; }
