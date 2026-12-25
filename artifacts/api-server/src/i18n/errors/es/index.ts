import type { Sentences } from "../translate.js";
import { general } from "./general.js";
import { account } from "./account.js";
import { people } from "./people.js";
import { posts } from "./posts.js";
import { media } from "./media.js";
import { memories } from "./memories.js";
import { messages } from "./messages.js";
import { trips } from "./trips.js";
import { events } from "./events.js";
import { buddies } from "./buddies.js";
import { layovers } from "./layovers.js";
import { places } from "./places.js";
import { safety } from "./safety.js";
import { libraries } from "./libraries.js";

/** Machine-made; not yet checked by a native speaker. Keys are the English sentences without their final full stop. */
export const es: Sentences = {
  ...general, ...account, ...people, ...posts, ...media, ...memories, ...messages, ...trips, ...events, ...buddies, ...layovers, ...places, ...safety, ...libraries,
};
