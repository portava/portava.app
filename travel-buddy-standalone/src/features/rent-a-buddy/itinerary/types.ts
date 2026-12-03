export const landmarkKinds = ['landmark', 'museum', 'market', 'park', 'viewpoint', 'food'] as const;
export type LandmarkKind = typeof landmarkKinds[number];

export interface TourStop {
  landmark: string;
  kind: LandmarkKind;
  teaser: string;
  details: string;
  preview: boolean;
  minutes?: number;
  photoId?: string;
}

export type PreviewStop = Pick<TourStop, 'landmark' | 'kind' | 'teaser'> & { hasPhoto?: boolean };
export interface TourUseOption { revision: number; revisionKey: string }
export interface TourItinerary { revision: number; stops: TourStop[] }
export interface TourPreview { revision: number; city?: string | null; totalStops: number; stops: PreviewStop[] }


export type TourPhotoSource =
  | { surface: 'host'; id: string; photoId: string }
  | { surface: 'preview' | 'booking'; id: string; revision: number; index: number };
export type BookedTourStop = Omit<TourStop, 'photoId'> & { hasPhoto?: boolean };
