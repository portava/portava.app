import React from 'react';
export const useSession = () => ({ userId: 'me', isAuthed: true, configured: true });
const Ctx = React.createContext<any>({ blockedIds: new Set(), blockerIds: new Set(), addBlock() {} });
export const useBlockedIds = () => React.useContext(Ctx);
export function BlockedIdsProvider({ children }: any) {
  const [blockedIds, set] = React.useState(new Set<string>());
  const value = React.useMemo(() => ({ blockedIds, blockerIds: new Set(), isLoading: false, loadFailed: false,
    addBlock: (id: string) => set(p => new Set([...p, id])), removeBlock() {}, refresh: async () => {} }), [blockedIds]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
