/**
 * The entry of the app (package.json "main"). The language comes first: every other module may hold a text that it
 * reads while it loads. Keep the two imports in this order.
 */
import './src/i18n/boot.ts';
import 'expo-router/entry';
