import React from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
/** No screen draws this. */
export const Orphan = ({ go }: any) => <Pressable onPress={go}><X /></Pressable>;
