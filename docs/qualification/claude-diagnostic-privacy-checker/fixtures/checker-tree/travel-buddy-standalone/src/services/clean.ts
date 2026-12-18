/** Nothing here is a diagnostic: names alone must not produce a finding. */
const catalog = { log: (token: string) => token.length, email: 'x' };
export const size = catalog.log('token');
export function note(query: string) { return `console.log(${query})`; }
