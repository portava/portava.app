/**
 * The line POST /events/:id/invite writes to event_activity_log for an invitation. An invitation
 * without it does not count (routes/events.ts, inviterHadAuthority), so a fixture of an honest
 * invitation carries both rows. The last key is the JSON path as the doubles look it up.
 */
export function invitationRecord(invite: { id: string; event_id: string; inviter_id: string; invitee_id: string }) {
  return {
    id: `log-${invite.id}`, event_id: invite.event_id, actor_id: invite.inviter_id, action: "user_invited",
    metadata: { inviteeId: invite.invitee_id }, "metadata->>inviteeId": invite.invitee_id,
  };
}
