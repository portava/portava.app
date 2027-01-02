/**
 * Telegraph §6.1 — the composer's `+` menu, and the two typed-compose sheets.
 *
 *   "[ + ]  Message…  [🎤]
 *    + menu: Camera Photos / Video GIF / Voice Memory Note / Location Portava
 *    The composer remains visually calm; rich actions live behind the + menu."
 *
 * MODAL RULE 6 (src/components/__tests__/TESTING.md): react-native's `Modal`
 * posts a macrotask on mount that corrupts RNTL's act scope, so it is replaced
 * with a synchronous View through a Proxy, and ONE Modal-rooted component per
 * file — a second one in the same file does not mount. The two compose sheets
 * live in `typedCompose.component.test.tsx` for that reason.
 *
 * VOICE MOVED. It was the file's example of an honestly-disabled entry, with
 * the reason "messages.media_type allows only image and video". Migration 2989
 * and `routes/telegraphVoice.ts` closed that, so Voice is AVAILABLE and GIF is
 * now the entry these cases exercise. The assertions did not get weaker: the
 * unavailable list is still checked exhaustively, every remaining reason must
 * still be a real sentence, and the available count is still pinned.
 *
 * SHOWN RED before commit: the VOICE entry's `available` flipped back to false
 * → "names all EIGHT, and says which cannot complete" and the VOICE-selects
 * case RED.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';

// NOTE: intentional stub — the menu keeps clear of the home bar, and no provider stands around it here.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));

// NOTE: intentional stub — TESTING.md Rule 6. Only the `Modal` key is
// intercepted; every other react-native export falls through via Reflect.get.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') {
        const R = require('react');
        return ({ children, visible }: any) =>
          visible ? R.createElement(target.View, null, children) : null;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});

import { ComposerPlusMenu } from '../composer/ComposerPlusMenu.tsx';
import { COMPOSER_ENTRIES, ENCRYPTED_CHAT_REASON, availableEntryCount, composerEntriesFor, composerEntry } from '../composer/composerMenu.ts';

describe('§6.1 — the menu is §6.1s eight, with honest availability', () => {
  it('names all EIGHT of §6.1, in the spec order, and says which cannot complete', () => {
    expect(COMPOSER_ENTRIES.map((e) => e.id)).toEqual([
      'CAMERA', 'PHOTOS', 'VIDEO', 'GIF', 'VOICE', 'MEMORY_NOTE', 'LOCATION', 'PORTAVA',
    ]);
    const unavailable = COMPOSER_ENTRIES.filter((e) => !e.available);
    expect(unavailable.map((e) => e.id).sort()).toEqual(['GIF', 'PORTAVA']);
    for (const e of unavailable) {
      // A reason, not a shrug. Long enough to name the actual obstacle.
      expect((e.unavailableReason ?? '').length).toBeGreaterThan(40);
    }
    expect(availableEntryCount()).toBe(6);
  });

  it('VOICE is available, and carries NO leftover reason', () => {
    // A stale reason beside `available: true` is how a menu ends up telling a
    // traveler why something does not work while it works.
    expect(composerEntry('VOICE').available).toBe(true);
    expect(composerEntry('VOICE').unavailableReason).toBeNull();
    expect(composerEntry('VOICE').kind).toBe('VOICE');
  });

  it('keeps all entries separate from the close action',async()=>{
    const close=jest.fn(),select=jest.fn();
    await render(<ComposerPlusMenu visible onClose={close} onSelect={select} />);
    for(const entry of COMPOSER_ENTRIES) {
      const button=screen.getByRole('button',{name:entry.label});
      for(let parent=button.parent;parent;parent=parent.parent) {
        expect(parent.props.accessible).not.toBe(true);
      }
    }
    await fireEvent.press(screen.getByRole('button',{name:'Close menu'}));
    expect(close).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
  });

  it('renders every entry, and an unavailable one states its reason INLINE', async () => {
    const onSelect = jest.fn();
    const onUnavailable = jest.fn();
    await render(
      <ComposerPlusMenu visible onClose={() => {}} onSelect={onSelect} onUnavailable={onUnavailable} />,
    );
    for (const e of COMPOSER_ENTRIES) {
      expect(screen.getByTestId(`telegraph-composer-entry-${e.id}`)).toBeTruthy();
    }
    // The reason is visible without tapping — a traveler should not have to
    // discover it by trying.
    expect(screen.getByTestId('telegraph-composer-reason-GIF')).toBeTruthy();
    expect(screen.getByTestId('telegraph-composer-reason-PORTAVA')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-composer-reason-CAMERA')).toBeNull();
    // VOICE works now, so it must NOT still be carrying an explanation.
    expect(screen.queryByTestId('telegraph-composer-reason-VOICE')).toBeNull();

    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-PORTAVA'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({ id: 'PORTAVA' }));
    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-PORTAVA'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({ id: 'PORTAVA' }));

    // §6.1's Voice entry SELECTS — it no longer refuses.
    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-VOICE'));
    expect(onSelect).toHaveBeenCalledWith('VOICE');

    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-LOCATION'));
    expect(onSelect).toHaveBeenCalledWith('LOCATION');
  });

  it('dispatches Rumazi only through an explicitly enabled trip handler', async () => {
    const onSelect = jest.fn();
    const onTrip = jest.fn();
    await render(<ComposerPlusMenu visible onClose={() => {}} onSelect={onSelect}
      portavaTrips={{ available: true, onSelect: onTrip }} />);
    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-PORTAVA'));
    expect(onTrip).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByTestId('telegraph-composer-reason-PORTAVA')).toBeNull();
    expect(screen.getByText('Rumazi (Trips)')).toBeTruthy();
  });

  it('keeps a wired but ineligible host unavailable', async () => {
    const onTrip = jest.fn();
    const onSelect = jest.fn();
    await render(<ComposerPlusMenu visible onClose={() => {}} onSelect={onSelect}
      portavaTrips={{ available: false, onSelect: onTrip }} />);
    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-PORTAVA'));
    expect(onTrip).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('telegraph-composer-reason-PORTAVA')).toBeTruthy();
  });

  it('cannot enable Rumazi with a boolean but no handler', async () => {
    const onSelect = jest.fn();
    const unwired = { available: true } as NonNullable<React.ComponentProps<typeof ComposerPlusMenu>['portavaTrips']>;
    await render(<ComposerPlusMenu visible onClose={() => {}} onSelect={onSelect} portavaTrips={unwired} />);
    await fireEvent.press(screen.getByTestId('telegraph-composer-entry-PORTAVA'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('telegraph-composer-reason-PORTAVA')).toBeTruthy();
  });

  it('in an encrypted chat nothing can be chosen, and every entry says why', async () => {
    const onSelect = jest.fn();
    const onTrip = jest.fn();
    await render(<ComposerPlusMenu visible encrypted gifsAvailable onClose={() => {}} onSelect={onSelect} portavaTrips={{ available: true, onSelect: onTrip }} />);
    for (const { id } of COMPOSER_ENTRIES) {
      expect(screen.getByTestId(`telegraph-composer-reason-${id}`)).toHaveTextContent(ENCRYPTED_CHAT_REASON);
      await fireEvent.press(screen.getByTestId(`telegraph-composer-entry-${id}`));
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(onTrip).not.toHaveBeenCalled();
  });

  it('an entry that never works keeps its own reason in an encrypted chat', () => {
    expect(composerEntriesFor({ deprioritizeEntertainment: false, encrypted: true }).find((e) => e.id === 'GIF')).toEqual(composerEntry('GIF'));
  });

  it('renders nothing when closed', async () => {
    await render(<ComposerPlusMenu visible={false} onClose={() => {}} onSelect={() => {}} />);
    expect(screen.queryByTestId('telegraph-composer-plus-menu')).toBeNull();
  });
});

it('a configured GIF picker is offered as a working selection',async()=>{const select=jest.fn();await render(<ComposerPlusMenu visible gifsAvailable onClose={()=>{}} onSelect={select}/>);expect(screen.queryByTestId('telegraph-composer-reason-GIF')).toBeNull();await fireEvent.press(screen.getByTestId('telegraph-composer-entry-GIF'));expect(select).toHaveBeenCalledWith('GIF');});
