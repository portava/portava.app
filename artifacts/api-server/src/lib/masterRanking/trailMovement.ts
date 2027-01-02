import { z } from 'zod';

export const trailMovement = z.object({
  end_place: z.string().uuid().toLowerCase(),
  end_revision: z.string().datetime({ offset: true }),
  mode: z.enum(['walk', 'bike', 'transit', 'rideshare', 'drive']),
  travel_seconds: z.number().int().positive().safe(),
  walking: z.number().int().nonnegative().safe(),
}).strict();
