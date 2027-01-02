import React from 'react';
import { router } from 'expo-router';
import { View } from 'react-native';
import { AppHeader } from '../ui/AppHeader.tsx';
import { column } from './BookingKit.tsx';

/** The light header of a Buddy page. It belongs to every state of the page: a person can leave while the page loads, and
 * when it could not be loaded. */
export function BuddyPageHeader({ title, onBack, quiet, inColumn, children }: React.PropsWithChildren<{ title: string; /** The page below is a column in the middle of a wide screen: the header stands over it. */ inColumn?: boolean; /** A step back inside the page. */ onBack?: () => void; /** Small and still, above a page with a headline of its own. */ quiet?: boolean }>) {
  const header = (
    <AppHeader variant="detail" title={title} quiet={quiet} rightActions={children ? [{ icon: children }] : undefined}
      onBack={onBack ?? (() => router.canGoBack() ? router.back() : router.replace('/(rent-a-buddy)/' as any))} />
  );
  return inColumn ? <View style={column}>{header}</View> : header;
}
