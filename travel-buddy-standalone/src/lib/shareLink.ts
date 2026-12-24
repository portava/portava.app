/**
 * A text and its link for the phone's share sheet (Share.share), so that the link is sent once.
 * An iPhone and a browser take the link beside the text and send both. Android takes only the
 * text, so there the link has to stand in it.
 */
import { Platform, type ShareContent } from 'react-native';

export function withLink(text: string, url: string): ShareContent {
  if (Platform.OS === 'android') return { message: text ? `${text}\n${url}` : url };
  return text ? { message: text, url } : { url };
}
