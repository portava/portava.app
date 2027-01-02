/**
 * Writes how long a screen took to a file on the phone, for the release limits in
 * docs/qualification/release-device-limits.md.
 *
 * Off, unless the build was made with EXPO_PUBLIC_DEVICE_TIMING=1. No build profile
 * sets it (releaseLimits.test.ts). A row holds the name of the screen and
 * times, never content or an account. Nothing is sent or logged: the operator
 * copies the file from the cache folder of the app over the cable.
 */
import { useEffect, useRef } from 'react';

export const deviceTimingOn = (): boolean => process.env.EXPO_PUBLIC_DEVICE_TIMING === '1';

export const DEVICE_TIMING_FILE = 'device-timing.json';
const MAX_ROWS = 2_000;

export interface ScreenTiming {
  /** One number for each start of the app. */
  launch: number;
  screen: string;
  /** cold: the first time since the screen was built; warm: a return to it. */
  open: 'cold' | 'warm';
  /** saved: from storage on the phone. memory: kept since the app started. any: the hook cannot tell. */
  source: 'saved' | 'memory' | 'any';
  ms: number;
  /** Since the JavaScript of the app began. The start of the app before that is not in it. */
  sinceJsMs: number;
}

const launch = Date.now();
let rows: ScreenTiming[] | null = null;
let writing = Promise.resolve();

async function append(row: ScreenTiming): Promise<void> {
  const fs: typeof import('expo-file-system/legacy') = require('expo-file-system/legacy');
  if (!fs.cacheDirectory) return;
  const file = fs.cacheDirectory + DEVICE_TIMING_FILE;
  if (!rows) {
    const before: unknown = await fs.readAsStringAsync(file).then(JSON.parse).catch(() => []);
    rows = Array.isArray(before) ? before : [];
  }
  rows = [...rows, row].slice(-MAX_ROWS);
  await fs.writeAsStringAsync(file, JSON.stringify(rows));
}

/** Call it when the content is set. The time ends when it has been drawn. */
export function recordScreen(screen: string, open: ScreenTiming['open'], source: ScreenTiming['source'], startedAt: number): void {
  if (!deviceTimingOn() || !(startedAt > 0)) return;
  // The first frame draws the content, the second one begins when it is there.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const now = Date.now();
    const row = { launch, screen, open, source, ms: now - startedAt, sinceJsMs: now - launch };
    writing = writing.then(() => append(row)).catch(() => { /* the measurement may not disturb the app */ });
  }));
}

/** For a part of a screen that has no focus of its own: from its first render to its first content. */
export function useContentTiming(screen: string, shown: boolean): void {
  const opened = useRef({ at: Date.now(), inMemory: shown });
  useEffect(() => {
    if (!shown || !opened.current.at) return;
    recordScreen(screen, 'cold', opened.current.inMemory ? 'memory' : 'any', opened.current.at);
    opened.current.at = 0;
  }, [screen, shown]);
}
