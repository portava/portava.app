import { canonicalUrl } from '../constants/canonicalUrl';
export const coldShare = (event: { id: string }) => canonicalUrl(`/event/${event.id}`);
