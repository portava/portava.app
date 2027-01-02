/**
 * The only event decisions used by file authorization. Load these lazily to
 * avoid initializing the event router when mediaAccess itself is imported.
 * Keep the exports explicit so the dependency checks can follow both rules
 * separately from unrelated attendance writes and conversation reads.
 */
export { eventPageShowsCover, eventShowsPhotos } from "../routes/events.js";
