import { people } from './people';
export * from '../../../src/services/rentABuddy.ts';
const buddy = (id: string) => ({ id, userId: id, displayName: people.find(p => p.id === id)?.name ?? id, tagline: null, bio: 'Synthetic buddy', languages: ['English'], city: 'Lisbon', country: 'Portugal', categories: ['city'], hourlyRateUsd: 20, status: 'active', verified: true, verifiedAt: null, averageRating: 5, reviewCount: 0, responseTimeH: 1, coverPhotoUrl: null, galleryUrls: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
export const getBuddyProfile = async (id: string) => ({ ok: true, data: { buddy: buddy(id), packages: [], addons: [], reviews: [], availability: [], savedByMe: false } });
export const getBuddyBlockedDates = async () => ({ ok: true, data: { blocked: [] } });
export const getBuddyReviews = async () => ({ ok: true, data: { reviews: [], total: 0 } });
export const searchBuddies = async () => ({ ok: true, data: { buddies: [], total: 0 } });
export const getAvailableNow = async () => ({ ok: true, data: { buddies: [] } });
export const getLaunchStatus = async () => ({ ok: false, error: 'offline' });
