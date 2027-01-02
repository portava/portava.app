/**
 * A video for a story is shown once more before it goes into the form, so that people see how it is cropped. On an
 * iPhone that preview has to come up over the sheet with "Camera" and "Photo Library", which is still open then:
 * beside an open sheet iOS shows nothing, and the video never arrives.
 *
 * The button, the sheet and the preview are the real ones. Played are the camera, the photo library and the phone
 * itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Modal, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { CONTENT_MEDIA_POLICIES } from '../../../lib/contentMediaPolicy.ts';
import { MOVE_MS, phone, wait } from '../../__tests__/iphoneSheets.tsx';
import { MediaPickerButton } from '../MediaPickerButton.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../__tests__/iphoneSheets.tsx').IphoneModal }));
// NOTE: intentional stub — the four native calls the sheet makes; the real module needs a phone.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
}));
// NOTE: intentional stub — the native player; what it plays is not the question here.
jest.mock('expo-av', () => ({ Video: () => null, ResizeMode: { COVER: 'cover' } }));

const clip = (name: string) => ({ canceled: false, assets: [{ uri: `file:///${name}.mp4`, type: 'video', mimeType: 'video/mp4', fileName: `${name}.mp4`, fileSize: 5_000_000, width: 1080, height: 1920, duration: 4_000 }] });
const PREVIEW = 'Preview your story video';
/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string) => screen.queryByText(words) !== null;
/** Long enough for two sheets that leave one after the other. */
const press = async (label: string) => { await act(async () => { fireEvent.press(screen.getByLabelText(label)); }); await wait(2 * MOVE_MS + 100); };
/** The form, what lies open over it, and whether the phone still takes touches. */
const now = () => [phone.page.up?.state ?? 'none', phone.page.up?.inside.up?.state ?? 'none', phone.frozen ? 'frozen' : 'alive'];

/** Like the story form: a sheet with the button, until something is chosen. */
function Form() {
  const [uri, setUri] = React.useState<string | null>(null);
  return <Modal visible>
    {uri ? <Text>{`In the story: ${uri}`}</Text>
      : <MediaPickerButton variant="area" label="Add photo or video" sheetTitle="New Story"
        composer={{ policy: CONTENT_MEDIA_POLICIES.story, canAddMore: true, onPickResult: async (asset: { uri: string }) => { setUri(asset.uri); return null; } } as never} />}
  </Modal>;
}

beforeEach(async () => {
  jest.useFakeTimers();
  phone.reset();
  jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValue({ granted: true } as never);
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({ granted: true } as never);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue(clip('beach') as never);
  jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue(clip('street') as never);
  await render(<Form />);
  await wait(MOVE_MS + 100);
  await press('Add photo or video');
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
});

it.each([
  ['Choose photo or video from library', 'file:///beach.mp4'],
  ['Take photo or video with camera', 'file:///street.mp4'],
])('shows the video over the open sheet, and "Use video" puts it into the story (%s)', async (way, uri) => {
  await press(way);
  expect(sees(PREVIEW)).toBe(true);

  await press('Use this video');
  expect(sees(`In the story: ${uri}`)).toBe(true);
  expect(sees(PREVIEW)).toBe(false);
  expect(now()).toEqual(['open', 'none', 'alive']);
});

it('goes back to the sheet for another video, and shows that one too', async () => {
  await press('Choose photo or video from library');
  await press('Re-pick video');
  expect(sees(PREVIEW)).toBe(false);
  expect(now()).toEqual(['open', 'open', 'alive']);

  await press('Take photo or video with camera');
  expect(sees(PREVIEW)).toBe(true);
  await press('Use this video');
  expect(sees('In the story: file:///street.mp4')).toBe(true);
  expect(now()).toEqual(['open', 'none', 'alive']);
});
