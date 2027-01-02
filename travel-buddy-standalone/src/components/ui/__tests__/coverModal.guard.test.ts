/**
 * React Native's own <Modal> lies above the page that a link or a notification opens. Every sheet takes the Modal of
 * components/ui/Modal.tsx, which goes then. AboveSheets (calls, safety questions) and the web's alert stay on purpose.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP = join(import.meta.dirname, '../../../..');
const STAY = ['src/components/AboveSheets.tsx', 'src/components/WebAlertHost.tsx', 'src/components/ui/Modal.tsx'];

function sources(folder: string): string[] {
  return readdirSync(join(APP, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test('only the layers that must stay on top use the Modal of React Native itself', () => {
  const files = [...sources('src'), ...sources('app')];
  assert.ok(files.length > 1000, 'the sources were not found');
  const direct = files.filter((file) => /import\s*\{[^}]*(?<!type )\bModal\b[^}]*\}\s*from\s*['"]react-native['"]/.test(readFileSync(join(APP, file), 'utf8')));
  assert.deepEqual(direct.sort(), STAY);
});
