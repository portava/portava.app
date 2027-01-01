/**
 * Where a booking stands, in the words of its pass: a headline, what comes next in one sentence, and the ground the pass
 * is printed on. It says only what the status and the agreed facts say. What becomes of the money is never in here: the
 * page says that itself, from what the server answered.
 */
import { showClock } from '../../lib/meetupTime.ts';
import { bookingStatusLabel, type BookingParty } from '../../services/rentABuddyLifecycle.ts';
import type { BuddyBooking } from '../../services/rentABuddy.ts';

/** `wait`: somebody else's turn. `ask`: this person's turn. `ahead`: agreed, on a day to come. `today` and `live`: now. `done` and `over`: past. `held`: being looked into. */
export type PassTone = 'wait' | 'ask' | 'ahead' | 'today' | 'live' | 'done' | 'over' | 'held';

export interface BookingMoment { tone: PassTone; headline: string; next: string }

type Facts = Pick<BuddyBooking, 'status' | 'bookingDate' | 'startTime' | 'meetingPlace' | 'quoteVersion' | 'quoteRetired' | 'buddyAccepted'>;

export function bookingMoment(booking: Facts, party: BookingParty | null, today: string, /** A plan of several bookings confirms this one. */ inPlan = false): BookingMoment {
  const asBuddy = party === 'buddy';
  const other = asBuddy ? 'your traveler' : 'your Buddy';
  switch (booking.status as string) {
    case 'pending':
    case 'requested':
      if (booking.quoteVersion && booking.quoteRetired) return { tone: 'ask', headline: 'Offer changed', next: 'Offer changed. Review a fresh offer to continue.' };
      if (booking.quoteVersion && booking.buddyAccepted) {
        if (asBuddy) return { tone: 'wait', headline: 'You said yes', next: 'It is booked once your traveler confirms the appointment.' };
        return { tone: 'ask', headline: 'Buddy said yes', next: inPlan ? 'This booking is part of a plan. Confirm it with the plan below.' : 'It is not booked yet. Check the price and the time, then confirm the appointment.' };
      }
      return asBuddy
        ? { tone: 'ask', headline: 'New request', next: 'A traveler is waiting for your answer.' }
        : { tone: 'wait', headline: 'Waiting for a yes', next: 'Your Buddy looks at your request next. Nothing is booked until they accept.' };
    case 'confirmed':
    case 'scheduled': {
      const isToday = booking.bookingDate === today;
      const hour = booking.startTime ? ` at ${showClock(booking.startTime, 'numeric')}` : '';
      const meet = booking.meetingPlace ? `Meet ${other} at ${booking.meetingPlace}${hour}.` : `Agree on a public meeting place with ${other}.`;
      return { tone: isToday ? 'today' : 'ahead', headline: isToday ? 'It is today' : 'You are booked', next: isToday && asBuddy && booking.meetingPlace ? `${meet} Start the session once you have met.` : meet };
    }
    case 'in_progress':
      return { tone: 'live', headline: 'Happening now', next: asBuddy ? 'Complete the session when your time together is over.' : 'Your session page holds the clock, your safety tools and the way to end it.' };
    case 'completed_pending_traveler_confirmation':
      return asBuddy
        ? { tone: 'wait', headline: 'Almost done', next: 'Your traveler has 24 hours to confirm or raise a problem.' }
        : { tone: 'ask', headline: 'Did it happen?', next: 'Confirm below that the session went ahead. If something was wrong, open a dispute instead.' };
    case 'completed':
      return { tone: 'done', headline: 'All done', next: asBuddy ? 'This booking is complete.' : 'You can book the same Buddy again or keep the chat open.' };
    case 'cancelled':
      return { tone: 'over', headline: 'Booking cancelled', next: 'This booking was cancelled.' };
    case 'cancelled_by_traveler':
      return { tone: 'over', headline: 'Booking cancelled', next: asBuddy ? 'This booking was cancelled by your traveler.' : 'You cancelled this booking.' };
    case 'cancelled_by_buddy':
      return { tone: 'over', headline: 'Booking cancelled', next: asBuddy ? 'You cancelled this booking.' : 'This booking was cancelled by your Buddy.' };
    case 'declined':
      return { tone: 'over', headline: 'Request declined', next: 'This request was declined. Nothing is booked.' };
    case 'expired':
      return { tone: 'over', headline: 'Request expired', next: 'This request is no longer open. Nothing is booked.' };
    case 'disputed':
      return { tone: 'held', headline: 'Under review', next: 'This booking is marked as disputed. Our support team decides.' };
    case 'no_show_pending':
      return { tone: 'held', headline: 'No-show reported', next: 'Both sides have two hours to say what happened.' };
    default: // a status this version does not know
      return { tone: 'held', headline: bookingStatusLabel(booking.status), next: 'You find the details of this booking below.' };
  }
}
