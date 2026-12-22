// Lab-only entry: the probe installs before React loads, then the app's own entry runs unchanged.
require('./lab-probe');
require('expo-router/entry');
global.__labProbe.start(require('expo-router').router, require('react-native'));
