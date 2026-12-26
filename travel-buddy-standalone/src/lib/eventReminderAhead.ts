/**
 * A reminder goes with its event. The server neither rings nor moves a reminder, so the phone that rings does it when the
 * event is read: called off, its alert goes; moved, the reminder keeps its distance to the start and the alert names the
 * new one.
 */
import { deleteEventReminder, updateEventReminder, type EventDetail, type EventReminder } from '../services/events.ts';
import { dropEventAlert, keepEventAlert, startInAlert } from './eventReminderAlerts.ts';

/** The reminder that still lies ahead, as it stands after that; one that has rung is over. */
export async function reminderAhead(
  event: Pick<EventDetail, 'id' | 'startsAt' | 'state'>, rows: EventReminder[], alert: Parameters<typeof keepEventAlert>[2],
): Promise<EventReminder | null> {
  if (!event.startsAt || event.state === 'cancelled' || event.state === 'archived') {
    for (const row of rows) await dropEventAlert(row.id);
    return null;
  }
  const next = rows.find((row) => !row.sent && Date.parse(row.remindAt) > Date.now());
  if (!next) return null;
  const named = await startInAlert(next.id);
  const later = named ? Date.parse(event.startsAt) - Date.parse(named) : 0;
  if (!later) return next;
  const at = new Date(Date.parse(next.remindAt) + later);
  await dropEventAlert(next.id);
  if (at.getTime() <= Date.now()) {
    await deleteEventReminder(event.id, next.id);
    return null;
  }
  const saved = await updateEventReminder(event.id, next.id, at.toISOString());
  await keepEventAlert(next.id, at, alert, saved.ok ? event.startsAt : named!); // not saved: the old start stays noted, and the next visit saves it
  return { ...next, remindAt: at.toISOString() };
}
