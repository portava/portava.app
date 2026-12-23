/** The question "photo or library?" in a browser, when another account signs in: whoever waits for a file gets "none". */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installWebAlert } from '../../lib/webAlert.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { WebAlertHost } from '../../components/WebAlertHost.tsx';
import { useMediaPicker } from '../useMediaPicker.ts';

it('is taken away, and the caller goes on without a file', async () => {
  installWebAlert();
  setDiscoveryViewerFromSession('ann');
  let pick!: ReturnType<typeof useMediaPicker>['pickMedia'];
  const Page = () => { pick = useMediaPicker().pickMedia; return <WebAlertHost />; };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<Page />); });
  const answered = jest.fn();
  await act(async () => { void pick({ title: 'Add cover photo' }).then(answered); });
  expect(document.body.textContent).toContain('Add cover photo');
  expect(answered).not.toHaveBeenCalled();
  await act(async () => { setDiscoveryViewerFromSession('ben'); });
  expect(document.body.textContent).not.toContain('Add cover photo');
  expect(answered.mock.calls).toEqual([[null]]);
  await act(async () => { root.unmount(); });
});
