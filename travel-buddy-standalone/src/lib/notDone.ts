/** One plain sentence for a tap whose change did not happen: "Could not save this buddy". Never let it go back in silence. */
import { tr, type MessageKey } from '../i18n/index.ts';
import { errorCopy } from './errorCopy.ts';
import { showAlert } from './showAlert.ts';

/** The callers say in English what did not happen; what is read stands in the language files. A new one needs a line here. */
const TITLES = {
  'leave this waitlist': 'common.notDoneLeaveThisWaitlist', 'send this request': 'common.notDoneSendThisRequest', follow: 'common.notDoneFollow', unfollow: 'common.notDoneUnfollow',
  'follow this person': 'common.notDoneFollowThisPerson', 'unfollow this person': 'common.notDoneUnfollowThisPerson', 'follow this traveler': 'common.notDoneFollowThisTraveler',
  'unfollow this traveler': 'common.notDoneUnfollowThisTraveler', 'follow this tag': 'common.notDoneFollowThisTag', 'unfollow this tag': 'common.notDoneUnfollowThisTag',
  'save this event': 'common.notDoneSaveThisEvent', 'take this event off your saved ones': 'common.notDoneTakeThisEventOffYourSavedOnes',
  'remove this event from your saves': 'common.notDoneRemoveThisEventFromYourSaves', 'save this buddy': 'common.notDoneSaveThisBuddy',
  'remove this buddy': 'common.notDoneRemoveThisBuddy', 'save this place': 'common.notDoneSaveThisPlace', 'save this gem': 'common.notDoneSaveThisGem',
  'remove this gem': 'common.notDoneRemoveThisGem', 'share this gem': 'common.notDoneShareThisGem', 'save this': 'common.notDoneSaveThis',
  'remove this from your saves': 'common.notDoneRemoveThisFromYourSaves', 'like this comment': 'common.notDoneLikeThisComment',
  'take back your like': 'common.notDoneTakeBackYourLike', 'like this highlight': 'common.notDoneLikeThisHighlight', 'delete this comment': 'common.notDoneDeleteThisComment',
  'delete this message': 'common.notDoneDeleteThisMessage', 'save your reaction': 'common.notDoneSaveYourReaction', 'take back your reaction': 'common.notDoneTakeBackYourReaction',
  'save your answer': 'common.notDoneSaveYourAnswer', 'admire this stamp': 'common.notDoneAdmireThisStamp', 'take this back': 'common.notDoneTakeThisBack',
  'stamp this': 'common.notDoneStampThis', 'remove your stamp': 'common.notDoneRemoveYourStamp', 'remove this stop': 'common.notDoneRemoveThisStop',
  'save this stop': 'common.notDoneSaveThisStop', 'save these dates': 'common.notDoneSaveTheseDates', 'save the new order': 'common.notDoneSaveTheNewOrder',
  'save what matters to you': 'common.notDoneSaveWhatMattersToYou', 'choose this passport': 'common.notDoneChooseThisPassport',
  'delete this passport': 'common.notDoneDeleteThisPassport', 'remove this booking': 'common.notDoneRemoveThisBooking', 'check this trip': 'common.notDoneCheckThisTrip', 'change this setting': 'common.notDoneChangeThisSetting',
} as const satisfies Record<string, MessageKey>;

export function notDone(what: keyof typeof TITLES, message?: unknown): void {
  sayNotDone(tr(TITLES[what]), message);
}

/** The same with a title of its own, for one that names somebody or something. */
export function sayNotDone(title: string, message?: unknown): void {
  showAlert(title, errorCopy(message, tr('common.pleaseTryAgain')));
}
