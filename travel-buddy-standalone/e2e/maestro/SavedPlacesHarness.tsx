// Device-only Expo entry. Keep the synthetic trip outside the shipped app routes.
import React from 'react';
import { registerRootComponent } from 'expo';
import { ExpoRoot } from 'expo-router';
import { requireNativeModule } from 'expo-modules-core';

// Refuse to seed storage if this entry is accidentally bundled into a normal app.
const { applicationId } = requireNativeModule<{ applicationId: string }>('ExpoApplication');
if (applicationId !== 'com.passporttravelbuddy.qual.maestro') {
  throw new Error('SavedPlacesHarness requires its own Android test package.');
}

// Metro supplies context at bundle time. The project also includes Node's require types.
declare const require: {
  context(path: string, recursive: boolean, filter: RegExp): React.ComponentProps<typeof ExpoRoot>['context'];
};
const routes = require.context('./fixtures', true, /\.tsx$/);
function SavedPlacesHarness() {
  return <ExpoRoot context={routes} />;
}
registerRootComponent(SavedPlacesHarness);
