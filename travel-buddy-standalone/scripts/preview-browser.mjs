#!/usr/bin/env node
/** Build the real BrowserFrame with local fixtures for the supported preview daemon. */
import { build } from 'esbuild';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(root, 'scripts/browser-preview');
const previewRoot = join(root, '.browser-preview');
const output = join(previewRoot, 'dist');
const require = createRequire(join(root, 'package.json'));
const packageRoot = name => dirname(require.resolve(`${name}/package.json`));
await mkdir(output, { recursive: true });
await mkdir(join(previewRoot, '.openai'), { recursive: true });
await Promise.all(['index.html', 'restaurant.html', 'restaurant.css', 'restaurant.js'].map(name => copyFile(join(fixture, name), join(output, name))));

await build({
  absWorkingDir: root,
  entryPoints: { app: join(fixture, 'index.jsx') },
  outdir: output,
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022'],
  jsx: 'automatic',
  sourcemap: true,
  logLevel: 'info',
  mainFields: ['browser', 'module', 'main'],
  conditions: ['browser', 'development'],
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json'],
  alias: {
    react: packageRoot('react'),
    'react-dom': packageRoot('react-dom'),
    'react-native': packageRoot('react-native-web'),
    'react-native-svg': join(packageRoot('react-native-svg'), 'src/ReactNativeSVG.web.ts'),
    'react-native-safe-area-context': join(packageRoot('react-native-safe-area-context'), 'src/index.tsx'),
  },
  define: {
    __DEV__: 'true',
    global: 'globalThis',
    'process.env.NODE_ENV': '"development"',
    'process.env.EXPO_PUBLIC_WEB_ORIGIN': '""',
    'process.env.EXPO_PUBLIC_API_BASE_URL': '""',
  },
});

// Local-only metadata. No Site is registered, no project ID is invented, and
// the native checkout itself receives no hosting manifest.
await writeFile(join(previewRoot, '.openai/hosting.json'), `${JSON.stringify({ static: { directory: 'dist' } }, null, 2)}\n`);
console.log(`Shared BrowserFrame preview built: ${output}`);
console.log(`Start the supported preview with: sites-preview start ${previewRoot}`);
console.log('Use the exact URL returned by the launcher. Rebuild and refresh after source edits.');
