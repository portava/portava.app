import type { TripPlanCategory } from '../../../types/models.ts';

const PLAN: readonly string[] = ['accommodation', 'activity', 'dining', 'transport', 'free_time', 'meeting_point', 'other'];

/** The plan's category for one that came with a suggestion ("food", "nightlife", …). */
export function planCategoryOf(category: string | undefined): TripPlanCategory {
  if (category === 'food') return 'dining';
  return category && PLAN.includes(category) ? category as TripPlanCategory : 'activity';
}
