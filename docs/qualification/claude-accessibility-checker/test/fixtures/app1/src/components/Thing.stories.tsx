import React from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
export const Excluded = ({ go }: any) => <Pressable onPress={go}><X /></Pressable>;
