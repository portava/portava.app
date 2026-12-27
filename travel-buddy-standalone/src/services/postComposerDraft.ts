import type { PickedMedia } from './media.ts';
import type { Place } from '../lib/location/placeTypes.ts';
import type { PostCategory } from '../types/models.ts';
import type { LocationPrivacyMode, PostVisibility } from './posts.ts';
import type { EntityMention } from '../components/mentionPositions.ts';
export interface PostComposerDraft {
    selectedType: string | null;
    selectedCategory: PostCategory | null;
    text: string;
    // Offsets in untrimmed draft text, before the optional location prefix.
    entityMentions?: EntityMention[];
    placeName: string;
    media: PickedMedia | null;
    vis: PostVisibility;
    selectedPlace: Place | null;
    addToPassport: boolean;
    filterId: string;
    filterIntensity: number;
    locationPrivacyMode: LocationPrivacyMode;
    scheduledTime: string | null;
    uploadOperation?: string;
    uploadCompleted?: boolean;
    uploadedMedia?: {
        url: string;
        thumbnailUrl?: string | null;
        mediaType?: string;
    };
    publicationOperation?: string;
    /** Written by a composer that offers "Trip only" and says who will see the post. Drafts of the older app do not have it. */
    audienceAsked?: boolean;
}
export function isPostComposerDraft(value: unknown): value is PostComposerDraft {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const d = value as PostComposerDraft;
    if (d.entityMentions !== undefined && (!Array.isArray(d.entityMentions) ||
        typeof d.text !== 'string' || d.entityMentions.some((m, index, all) =>
            !m || (m.type !== 'place' && m.type !== 'event') ||
            typeof m.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(m.id) ||
            !Number.isInteger(m.startChar) || !Number.isInteger(m.endChar) ||
            m.startChar < (all[index - 1]?.endChar ?? 0) || m.endChar > d.text.length ||
            m.endChar <= m.startChar + 1 || d.text[m.startChar] !== '@'))) return false;
    return typeof d.text === 'string' && d.text.length <= 5000 && typeof d.placeName === 'string' &&
        (d.selectedType === null || ['post_update', 'ask_question', 'share_moment', 'share_postcard', 'share_hidden_gem', 'share_food_spot', 'share_highlight'].includes(d.selectedType)) && (d.selectedCategory === null || ['hotel', 'food', 'nightlife', 'beach', 'activity', 'transport', 'airport', 'visa', 'safety', 'tip', 'question'].includes(d.selectedCategory)) &&
        ['public', 'private', 'trip_only'].includes(d.vis) && typeof d.addToPassport === 'boolean' && typeof d.filterId === 'string' && Number.isFinite(d.filterIntensity) && d.filterIntensity >= 0 && d.filterIntensity <= 100 &&
        (d.uploadedMedia === undefined || !!d.uploadedMedia && typeof d.uploadedMedia.url === 'string' && d.uploadedMedia.url.startsWith('post-media/')) &&
        (d.media === null || !!d.media && typeof d.media.uri === 'string' && ['image', 'video'].includes(d.media.type ?? '') && typeof d.media.mimeType === 'string') && (d.selectedPlace === null || !!d.selectedPlace && typeof d.selectedPlace === 'object') &&
        ['none', 'hidden', 'city_only', 'delayed_until_exit', 'delayed_until_time', 'trusted_circle_only', 'neighborhood_only'].includes(d.locationPrivacyMode) && (d.scheduledTime === null || typeof d.scheduledTime === 'string' && Number.isFinite(Date.parse(d.scheduledTime)));
}
export const postComposerNonempty = (d: PostComposerDraft) => !!d.text.trim() || !!d.media || !!d.placeName.trim();
/** The older app saved each trip draft as public and told its author that it would not be in the public feeds. So that
 * "public" was not chosen: the draft comes back for the people on the trip. A private one stays private. */
export const restoreTripDraft = (d: PostComposerDraft): PostComposerDraft =>
    d.audienceAsked ? d : { ...d, vis: d.vis === 'public' ? 'trip_only' : d.vis, audienceAsked: true };
