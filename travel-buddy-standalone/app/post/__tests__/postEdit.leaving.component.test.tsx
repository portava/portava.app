/** Editing a post: what was typed is not lost without a word, and after a save nobody is asked. In the library's real native stack. */
import { swipeBack } from '../../../src/components/__tests__/iphoneSwipeBack.ts';
import React from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import EditPost from '../edit/[id].tsx';
import { getPostById, updatePost } from '../../../src/services/posts.ts';

const mockNav = createNavigationContainerRef<any>();
jest.mock('../../../src/services/posts.ts', () => ({ ...jest.requireActual('../../../src/services/posts.ts'), getPostById: jest.fn(), updatePost: jest.fn() }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'p1' }), router: { back: () => mockNav.goBack(), canGoBack: () => mockNav.canGoBack() } }));
// NOTE: intentionally exhaustive — whose post it is, and whether somebody is signed in.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'a', configured: true, loading: false, isAuthed: true }) }));

const Stack = createNativeStackNavigator<any>();
const Post = () => <Text>The post</Text>;
const alert = jest.spyOn(Alert, 'alert');
const page = () => mockNav.getCurrentRoute()?.name;
const answer = (text: string) => act(async () => { alert.mock.calls.at(-1)![2]!.find(button => button.text === text)!.onPress?.(); });
const words = () => screen.getByPlaceholderText(/Share your travel moment/);

beforeEach(async () => {
  alert.mockReset();
  jest.mocked(getPostById).mockResolvedValue({ ok: true, data: { id: 'p1', authorId: 'a', content: 'Old words', visibility: 'public', mediaUrls: [] } } as never);
  jest.mocked(updatePost).mockReset().mockResolvedValue({ ok: true } as never);
  await render(<NavigationContainer ref={mockNav}><Stack.Navigator><Stack.Screen name="post" component={Post} /><Stack.Screen name="edit" component={EditPost} /></Stack.Navigator></NavigationContainer>);
  await act(async () => { mockNav.navigate('edit'); });
  await screen.findByPlaceholderText(/Share your travel moment/);
});

it('leaves at once when nothing was changed', async () => {
  expect(await swipeBack('edit')).toBe(false);
  expect(page()).toBe('post');
  expect(alert).not.toHaveBeenCalled();
});

it('asks before a swipe or a button takes typed words away, keeps them, or lets them go', async () => {
  await fireEvent.changeText(words(), 'New words');
  expect(await swipeBack('edit')).toBe(true);
  expect(alert.mock.calls[0][0]).toBe('Discard changes?');
  await answer('Keep editing');
  expect(page()).toBe('edit');
  expect(words().props.value).toBe('New words');
  await act(async () => { mockNav.goBack(); });
  expect(alert).toHaveBeenCalledTimes(2);
  await answer('Discard');
  expect(page()).toBe('post');
  expect(updatePost).not.toHaveBeenCalled();
});

it('goes back after a save without a question', async () => {
  await fireEvent.changeText(words(), 'New words');
  await act(async () => { await fireEvent.press(screen.getByLabelText('Save changes')); });
  await waitFor(() => expect(page()).toBe('post'));
  expect(alert).not.toHaveBeenCalled();
});

it('still asks after a save that failed', async () => {
  jest.mocked(updatePost).mockResolvedValue({ ok: false, message: 'offline' } as never);
  await fireEvent.changeText(words(), 'New words');
  await act(async () => { await fireEvent.press(screen.getByLabelText('Save changes')); });
  expect(alert).toHaveBeenCalledWith('Could not save', expect.any(String));
  expect(await swipeBack('edit')).toBe(true);
  expect(alert.mock.calls.at(-1)![0]).toBe('Discard changes?');
});
