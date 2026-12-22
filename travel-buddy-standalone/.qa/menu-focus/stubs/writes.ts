// Nothing leaves the simulator. Outcome is chosen by the person's id.
async function result(id: string) {
  if (id === 'sol' || id === 'rolf') await new Promise(r => setTimeout(r, 12000));
  else await new Promise(r => setTimeout(r, 300));
  return id === 'rex' || id === 'rolf' ? { ok: false, error: 'refused' } : { ok: true };
}
import { noteAccessReduced } from '../../../src/services/accessRevocation.ts';
import { invalidateDiscoveryCaches } from '../../../src/services/discoveryViewerScope.ts';
// The real services retire cached content before they resolve.
const reduced = (blocked: boolean) => async (id: string) => { const r = await result(id); if (r.ok) noteAccessReduced(id, { blocked }); return r; };
export const stubResult = result;
export const blockUser = reduced(true), muteUser = reduced(false);
export const unmuteUser = async (id: string) => { const r = await result(id); if (r.ok) invalidateDiscoveryCaches(); return r; };
export const unblockUser = result, restrictUser = result, unrestrictUser = result;
