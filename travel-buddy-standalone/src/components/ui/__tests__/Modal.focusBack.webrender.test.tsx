/**
 * A sheet in a browser (real react-native-web): the keyboard goes back to what opened it. A sheet whose field takes the
 * focus by itself, and a form opened from a menu, used to leave the keyboard at the top of the page.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Pressable, Text, TextInput } from 'react-native';
import { Modal } from '../Modal.tsx';

let root: Root;
const press = (name: string) => act(async () => { const at = document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!; at.focus(); at.click(); });
const has = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName;

function Button({ name, onPress }: { name: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress}><Text>{name}</Text></Pressable>;
}
function Page({ field = true, gone = false }: { field?: boolean; gone?: boolean }) {
  const [open, setOpen] = React.useState<'menu' | 'form' | null>(null);
  return <>
    <Button name="First on the page" onPress={() => {}} />
    {gone && open ? null : <Button name="Write" onPress={() => setOpen('form')} />}
    <Button name="More" onPress={() => setOpen('menu')} />
    <Modal visible={open === 'menu'} onRequestClose={() => setOpen(null)}><Button name="Report" onPress={() => setOpen('form')} /></Modal>
    <Modal visible={open === 'form'} onRequestClose={() => setOpen(null)}>
      {field ? <TextInput accessibilityLabel="Reason" autoFocus /> : null}
      <Button name="Close" onPress={() => setOpen(null)} />
    </Modal>
  </>;
}
const draw = (page: React.ReactNode) => act(async () => { root.render(page); });
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root')!); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

it('gives the keyboard back to the button that opened a sheet with a field', async () => {
  await draw(<Page />);
  await press('Write');
  expect(has()).toBe('Reason');
  await press('Close');
  expect(document.querySelector('[aria-label="Reason"]')).toBeNull();
  expect(has()).toBe('Write');
});

it('does the same for a sheet without a field', async () => {
  await draw(<Page field={false} />);
  await press('Write');
  await press('Close');
  expect(has()).toBe('Write');
});

it('goes back to the button of the menu when the menu opened the form', async () => {
  await draw(<Page />);
  await press('More');
  await press('Report');
  expect(has()).toBe('Reason');
  await press('Close');
  expect(has()).toBe('More');
});

it('leaves the focus alone when what opened the sheet is gone', async () => {
  await draw(<Page gone />);
  await press('Write');
  await draw(<Page gone />);
  await act(async () => { document.querySelector<HTMLElement>('[aria-label="Close"]')!.click(); });
  expect(['BODY', 'Write']).toContain(has());
});
