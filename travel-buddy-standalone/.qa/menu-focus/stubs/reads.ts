import { people } from './people';
export const getMyFollowing = async () => ({ ok: true, data: people });
export const getMyFollowers = async () => ({ ok: true, data: [] });
export const getMyCircleAgeSettings = async () => ({ ok: true, data: null });
export const updateCircleAgeSettings = async () => ({ ok: true });
export const getCircleAvailability = async () => ({ ok: true, data: { members: [] } });
export const openCircleChat = async () => ({ ok: false });
