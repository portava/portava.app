import { archivedPlaces } from './archive.ts';
import { handlePhoton } from './handler.ts';

const keys = [Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), ...Object.values(
  JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}') as Record<string, string>
)].filter((key): key is string => typeof key === 'string' && key.length > 0);

Deno.serve((req: Request) => handlePhoton(req, keys, Deno.env.get('HEIGIT_API_KEY'), archivedPlaces));
