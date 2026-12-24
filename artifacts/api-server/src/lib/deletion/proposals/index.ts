/** Every proposal, and the questions they belong to. See types.ts. */
import type { GroupProposals, ProposalGroup, TableProposal } from './types.js';
import { own } from './own.js';
import { usage } from './usage.js';
import { whereabouts } from './whereabouts.js';
import { trips } from './trips.js';
import { gatherings } from './gatherings.js';
import { chats } from './chats.js';
import { knowledge } from './knowledge.js';
import { reviews } from './reviews.js';
import { reports } from './reports.js';
import { trust } from './trust.js';
import { safety } from './safety.js';
import { bookings } from './bookings.js';
import { offers } from './offers.js';
import { staff } from './staff.js';
import { returning } from './returning.js';
export * from './types.js';

/** In the order of the owner's list. */
const QUESTIONS: readonly GroupProposals[] = [own, usage, whereabouts, trips, gatherings, chats, knowledge, reviews, reports, trust, safety, bookings, offers, staff, returning];
export const PROPOSAL_GROUPS: readonly ProposalGroup[] = QUESTIONS.map(({ group }) => group);
export const TABLE_PROPOSALS: readonly TableProposal[] = QUESTIONS.flatMap(({ group, tables }) => tables.map(proposal => ({ ...proposal, group: group.id })));
