import { createHash } from "node:crypto";
import { isLivePlacesCapabilityEnabled } from "../featureFlags.js";

export type RecapSource = {
  id: string;
  type: "place_day_post" | "moment_contribution";
  postId: string | null;
  contributorId: string | null;
  caption: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  mediaType: string | null;
  createdAt: string | null;
};

export async function areRecapsEnabled(sc: any, kind: "place" | "moment"): Promise<boolean> {
  return isLivePlacesCapabilityEnabled(sc, kind === "place" ? "place_recaps_enabled" : "moment_recaps_enabled");
}

export function recapSourceHash(sources: RecapSource[]): string {
  return createHash("sha256").update(JSON.stringify(sources.map((s) => [s.type, s.id, s.postId, s.createdAt]))).digest("hex");
}

/** Deterministic, labeled suggestions. The model is intentionally not allowed
 * to invent claims; every chapter names its exact source IDs. */
export function proposeRecapChapters(sources: RecapSource[]) {
  return sources.slice(0, 3).map((source, ordinal) => ({
    ordinal, title: ordinal === 0 ? "The day begins" : `Shared highlight ${ordinal + 1}`,
    body: source.caption?.slice(0, 280) ?? "A shared moment from this recap.",
    sourceIds: [source.id], origin: "compass_suggested" as const,
  }));
}

/**
 * Suggested chapters in the reader's language. A stored version stays as it was written, because what is published is
 * never rewritten. `captionOf` gives the words of the post behind a chapter: a chapter that quotes them is not ours.
 */
export function chaptersForReader<T extends { title: string; body: string; origin: string }>(
  locale: ServerLocale, chapters: T[], captionOf: (chapter: T) => string | null | undefined,
): T[] {
  if (locale === SOURCE_LOCALE) return chapters;
  return chapters.map((chapter) => (chapter.origin !== "compass_suggested" ? chapter : {
    ...chapter,
    title: storedText(locale, "area", chapter.title),
    body: captionOf(chapter) == null ? storedText(locale, "area", chapter.body) : chapter.body,
  }));
}

import { SOURCE_LOCALE, type ServerLocale } from "../../i18n/index.js";
import { storedText } from "../../i18n/stored.js";
