/** The month grid in the week and the words of the person: a day in the wrong column is a wrong date. */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ar } from '../../../i18n/catalogs/ar/index.ts';
import { vi } from '../../../i18n/catalogs/vi/index.ts'; import { ko } from '../../../i18n/catalogs/ko/index.ts'; import { zh } from '../../../i18n/catalogs/zh/index.ts'; import { es } from '../../../i18n/catalogs/es/index.ts'; import { th } from '../../../i18n/catalogs/th/index.ts';
import { setActiveLocale, type Catalog } from '../../../i18n/core.ts';
import { setPhoneFirstWeekday } from '../../../i18n/format.ts';
import { GlobalCalendarPicker } from '../GlobalCalendarPicker.tsx';

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const open = (onConfirm = jest.fn()) => render(
  <SafeAreaProvider initialMetrics={metrics}>
    <GlobalCalendarPicker visible mode="single" allowPast value="2030-05-01" onCancel={jest.fn()} onConfirm={onConfirm} />
  </SafeAreaProvider>,
);
/** The column of a day, and the texts over the grid from the first column to the last. */
function place(screen: Awaited<ReturnType<typeof open>>, name: string, heads: string[]) {
  const cell = screen.getByRole('button', { name });
  const over = screen.getByText(heads[0]!).parent!.children.map((head) => (typeof head === 'string' ? head : head.children.join('')));
  return { column: cell.parent!.children.indexOf(cell), over };
}
afterEach(() => { setActiveLocale('en', null); setPhoneFirstWeekday(null); });

// 1 May 2030 is a Wednesday.
it.each([
  ['en', null, 'May 2030', 'May 1, 2030', ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], 3],
  ['vi', vi, 'Tháng 5 năm 2030', '1 thg 5, 2030', ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'], 2],
  ['ar', ar, 'مايو 2030', '1 مايو 2030', ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'], 4],
  ['ko', ko, '2030년 5월', '2030년 5월 1일', ['일', '월', '화', '수', '목', '금', '토'], 3],
  ['zh', zh, '2030年5月', '2030年5月1日', ['一', '二', '三', '四', '五', '六', '日'], 2],
  ['es', es, 'Mayo de 2030', '1 may 2030', ['L', 'M', 'X', 'J', 'V', 'S', 'D'], 2],
  ['th', th, 'พฤษภาคม 2030', '1 พ.ค. 2030', ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'], 3],
] as const)('in %s puts each day under its weekday, and gives back the day that was tapped', async (locale, words, title, day, heads, column) => {
  setActiveLocale(locale, words as Catalog | null);
  const confirm = jest.fn();
  const screen = await open(confirm);
  expect(screen.getByRole('header')).toHaveTextContent(title);
  expect(place(screen, day, [...heads])).toEqual({ column, over: [...heads] });
  await fireEvent.press(screen.getByRole('button', { name: day }));
  await fireEvent.press(screen.getAllByRole('button').at(-1)!); // Confirm
  expect(confirm).toHaveBeenCalledWith('2030-05-01');
});

it("begins the week where the phone's calendar begins it", async () => {
  setPhoneFirstWeekday(1);
  expect(place(await open(), 'May 1, 2030', ['Mo'])).toEqual({ column: 2, over: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] });
});
