import { people } from './people';
const guests = { sent: [], invited: [], members: [], canSelect: () => false, reload() {}, loading: false };
export const useTripGuestList = () => guests;
export const useHighlightRingState = () => null;
export const useNavBarScrollHandler = () => undefined;
export const NavBarFiller = () => null;
export const usePlainBottomInset = () => 40;
export const useBottomInset = () => 40;
const members = people.map(p => ({ userId: p.id, name: p.name, handle: p.id, avatarUrl: null, statusLabel: 'not_shared', areaLabel: null,
  planCheckInStatus: null, safeReturnActive: false, liveShareActive: false, liveShareExpiresAt: null, ghostMode: false, updatedAt: '2026-12-16T12:00:00Z' }));
const crew = { members, totalCount: members.length, featureEnabled: true, loading: false, error: null, refresh() {} };
export const useTripCrewMap = () => crew;
export const useUserInteractionContext = () => ({ context: null });
export const useRelationshipLabel = () => null;
const scope = { key: 'qa', owner: { ownerId: 'me' }, isCurrent: () => true };
export const useNotificationScope = () => scope;
export const useStickyBarInset = () => ({ inset: 100, onBarLayout() {} });
