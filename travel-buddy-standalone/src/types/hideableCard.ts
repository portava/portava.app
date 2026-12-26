/** What a card can offer to hide or mute. Types only: the server's tests compile the types of the app, and must not reach its services through them. */
export interface HideableCard { category?: string | null; topics?: readonly string[] | null }
/** The same as the server sends it with a card. */
export interface CardFeedback { category: string | null; hashtags: string[] }
