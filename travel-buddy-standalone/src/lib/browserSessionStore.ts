/** One ephemeral browser, owned by the current app session. Optional public-link history lives separately in browserPreferences. */
export type BrowserSource = { title: string; subtitle?: string };

export type BrowserOpenOptions = {
  source?: BrowserSource;
  /** Close an originating native sheet only when leaving it for a Rumazi route. */
  beforeNavigate?: () => void;
};

export type BrowserSession = {
  id: number;
  url: string;
  source: BrowserSource;
  beforeNavigate?: () => void;
};

export function createBrowserSessionStore() {
  let session: BrowserSession | null = null;
  let nextId = 1;
  let generation = 0;
  let blockers = 0;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  const close = (id?: number) => {
    if (!session || id !== undefined && session.id !== id) return false;
    session = null;
    notify();
    return true;
  };

  return {
    getSnapshot: () => session,
    getGeneration: () => generation,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open(url: string, options: BrowserOpenOptions = {}) {
      if (blockers) return false;
      // A second tap must not remount a website or discard a form already in use.
      if (session) return session.url === url;
      session = {
        id: nextId++, url,
        source: { title: options.source?.title.trim() || 'Rumazi', subtitle: options.source?.subtitle?.trim() },
        beforeNavigate: options.beforeNavigate,
      };
      notify();
      return true;
    },
    close,
    /** Account, route and urgent transitions invalidate deferred handoffs too. */
    invalidate() { generation++; close(); },
    isBlocked: () => blockers > 0,
    /** Calls and safety prompts take priority, including while already visible. */
    acquireBlock() {
      blockers++;
      generation++;
      close();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        blockers--;
      };
    },
  };
}

export const browserSessionStore = createBrowserSessionStore();
