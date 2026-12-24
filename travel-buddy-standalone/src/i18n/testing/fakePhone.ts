/**
 * For component tests: a phone as far as the language of the app is concerned. Its languages, its clock, one file,
 * and the two layout switches that a run reads when it begins. Not part of the app: no app file may import it.
 *
 *   jest.mock('expo-localization', () => require('.../fakePhone.ts').localization());   and so on
 *
 * The state lives on globalThis, because jest.resetModules() stands for the end of a run.
 */
const RTL = /^(ar|he|fa|ur)\b/;

interface FakePhone {
  tags: string[];
  clock24: boolean | null;
  file: string | null;
  allowRTL: boolean;
  forceRTL: boolean;
  /** The direction this run was laid out in. */
  layoutRTL: boolean;
  appState: 'active' | 'background';
  listeners: ((state: string) => void)[];
  reloads: number;
  refusesReload: boolean;
  /**
   * 'full': a write cuts the file off and then fails, as a full phone does; putting the old content back still works.
   * 'forgetful': a write is lost without an error. 'broken': nothing answers.
   */
  disk: 'fine' | 'full' | 'forgetful' | 'broken';
}

const NEW: FakePhone = {
  tags: ['en-US'], clock24: null, file: null, allowRTL: true, forceRTL: false, layoutRTL: false,
  appState: 'active', listeners: [], reloads: 0, refusesReload: false, disk: 'fine',
};
const store = globalThis as typeof globalThis & { __fakePhone?: FakePhone };
export const phone: FakePhone = (store.__fakePhone ??= { ...NEW });

export function resetPhone(facts: Partial<FakePhone> = {}): void { Object.assign(phone, NEW, { listeners: [] }, facts); }

/** A run begins: what the switches and the phone's own language say now is its direction until it ends. */
export function beginRun(appState: FakePhone['appState'] = 'active'): void {
  Object.assign(phone, { appState, listeners: [], reloads: 0, layoutRTL: phone.forceRTL || (phone.allowRTL && RTL.test(phone.tags[0] ?? '')) });
}
export function comeToFront(): void { for (const tell of [...phone.listeners]) tell('active'); }

export const localization = () => ({
  getLocales: () => phone.tags.map((languageTag) => ({ languageTag })),
  getCalendars: () => [{ uses24hourClock: phone.clock24 }],
});

export function fileSystem() {
  const guard = () => { if (phone.disk === 'broken') throw new Error('the file system does not answer'); };
  class File {
    constructor(...parts: string[]) { if (parts.join('/') !== 'documents/portava-language.json') throw new Error(`another file: ${parts}`); }
    get exists(): boolean { guard(); return phone.file !== null; }
    textSync(): string { guard(); if (phone.file === null) throw new Error('no such file'); return phone.file; }
    write(text: string): void {
      guard();
      if (phone.disk === 'forgetful') return;
      const before = phone.file;
      if (phone.disk !== 'full' || text === previous) { phone.file = text; return; }
      previous = before;
      phone.file = text.slice(0, 5);
      throw new Error('no space left');
    }
    delete(): void { guard(); phone.file = null; }
  }
  let previous: string | null = null;
  return { File, Paths: { document: 'documents' } };
}

export const expo = () => ({
  reloadAppAsync: async () => {
    phone.reloads += 1;
    if (phone.refusesReload) throw new Error('no screen');
  },
});

/** Stands for react-native/Libraries/ReactNative/I18nManager. The constants are those of the run, as on a phone. */
export const i18nManager = () => ({
  __esModule: true,
  default: {
    getConstants: () => ({ isRTL: phone.layoutRTL, doLeftAndRightSwapInRTL: true }),
    allowRTL: (allow: boolean) => { phone.allowRTL = allow; },
    forceRTL: (force: boolean) => { phone.forceRTL = force; },
    swapLeftAndRightInRTL: () => {},
    isRTL: phone.layoutRTL,
    doLeftAndRightSwapInRTL: true,
  },
});

/** Stands for react-native/Libraries/AppState/AppState. */
export const appState = () => ({
  __esModule: true,
  default: {
    currentState: phone.appState,
    addEventListener: (_type: string, tell: (state: string) => void) => {
      phone.listeners.push(tell);
      return { remove: () => { phone.listeners = phone.listeners.filter((one) => one !== tell); } };
    },
  },
});
