export const landmarkKinds = ['landmark', 'museum', 'market', 'park', 'viewpoint', 'food'] as const;
export type LandmarkKind = typeof landmarkKinds[number];

export interface TourStop {
  landmark: string;
  kind: LandmarkKind;
  teaser: string;
  details: string;
  preview: boolean;
  minutes?: number;
}

export type PreviewStop = Pick<TourStop, 'landmark' | 'kind' | 'teaser'>;
export interface TourItinerary { revision: number; stops: TourStop[] }
export interface TourPreview { city?: string | null; totalStops: number; stops: PreviewStop[] }
