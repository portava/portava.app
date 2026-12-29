/**
 * The rows of a conversation, and a phone that shows them: for suites that mount a chat screen with its real list.
 *
 * Jest draws rows but measures nothing, so `Device` plays the phone: it gives every drawn row its height, reports the
 * new content size, moves the list when the list asks for it, and reports that scroll. Rows differ in height, as
 * messages do, so a place worked out from the average row is wrong until the rows around it are measured.
 * The suite sends `ScrollView.prototype.scrollTo` to `asked` of its device.
 */
import { jest } from '@jest/globals';
import { act, fireEvent, screen } from '@testing-library/react-native';
import type { Message } from '../../../services/messaging.ts';

/** Message n of a conversation, 1 the oldest. */
export type Row = Message;
const TALL = [44, 210, 68, 44, 320, 92, 44, 132];
export const heightOf = (n: number) => TALL[n % TALL.length]!;
export const row = (n: number, more: object = {}): Row => ({
  id: `m${n}`, threadId: 'thread', senderId: n % 3 ? 'other' : 'viewer', senderName: null, senderHandle: null, senderAvatarUrl: null,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(), sequence: n, msgType: 'text', body: `row ${n}.`, displayBody: `row ${n}.`,
  originalBody: `row ${n}.`, deleted: false, reactions: [], ...more,
}) as unknown as Row;

export class Device {
  height = 600; offset = 0; content = 0; readonly known = new Map<string, string>(); asked: { y: number; animated?: boolean } | null = null;
  list() { return screen.root!.queryAll((n) => n.type === 'RCTScrollView' && typeof n.props.onScrollToIndexFailed === 'function')[0] ?? null; }
  private text(node: { children: unknown[] }): string { return node.children.map((c) => typeof c === 'string' ? c : this.text(c as { children: unknown[] })).join(''); }
  /** Where every drawn row is now. */
  rows() {
    const at = new Map<string, { y: number; height: number }>(); let y = 0;
    const box = this.list()?.children.at(-1) as { children: { props: Record<string, any>; children: unknown[] }[] } | undefined;
    const cells: { node: any; key: string; y: number; height: number }[] = [];
    for (const node of box?.children ?? []) {
      const n = /row (\d+)\./.exec(this.text(node))?.[1];
      const height = n ? heightOf(Number(n)) + this.extra(Number(n)) : typeof node.props.onLayout === 'function' ? 30 : Number([node.props.style].flat().at(-1)?.height ?? 0);
      if (typeof node.props.onLayout === 'function') cells.push({ node, key: n ? `m${n}` : this.text(node), y, height });
      if (n) at.set(`m${n}`, { y, height });
      y += height;
    }
    return { at, cells, total: y };
  }
  extra: (n: number) => number = () => 0;
  glide = 0; private gliding: { from: number; to: number; at: number } | null = null; // how long an animated scroll takes; 0: it is there at once
  quiet = false; // a phone says nothing of a scroll to where the list stands already
  private clamp(y: number) { return Math.max(0, Math.min(y, this.content - this.height)); }
  scrollEvent(y = this.offset) {
    return { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: this.content }, layoutMeasurement: { width: 400, height: this.height } }, timeStamp: Date.now() };
  }
  async resize(height: number) { this.height = height; await fireEvent(this.list()!, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } }); }
  /** Runs until the time is over; every tick lays out what was drawn and carries out the last scroll that was asked for. */
  async run(ms: number) {
    for (let t = 0; t < ms; t += 20) {
      const list = this.list();
      if (list) {
        if (!this.known.has('list')) { this.known.set('list', ''); await this.resize(this.height); }
        const { cells, total } = this.rows();
        for (const cell of cells) {
          const place = `${cell.y}:${cell.height}`;
          if (this.known.get(cell.key) === place) continue;
          this.known.set(cell.key, place);
          await act(async () => { cell.node.props.onLayout({ nativeEvent: { layout: { x: 0, y: cell.y, width: 400, height: cell.height } } }); });
        }
        if (total !== this.content) { this.content = total; await act(async () => { this.list()?.props.onContentSizeChange(400, total); }); }
        if (this.asked?.animated && this.glide) { this.gliding = { from: this.offset, to: this.asked.y, at: 0 }; this.asked = null; }
        if (this.asked) this.gliding = null; // any other scroll takes its place
        if (this.gliding) {
          const move = this.gliding; move.at = Math.min(move.at + 20, this.glide);
          this.offset = this.clamp(move.from + (move.to - move.from) * move.at / this.glide);
          if (move.at === this.glide) this.gliding = null;
          if (!this.gliding || move.at % 120 === 0) await act(async () => { this.list()?.props.onScroll(this.scrollEvent()); });
        }
        if (this.asked) {
          const y = this.clamp(this.asked.y), stays = y === this.offset; this.asked = null; this.offset = y;
          if (!stays || !this.quiet) await act(async () => { this.list()?.props.onScroll(this.scrollEvent()); });
        }
      }
      await act(async () => { await jest.advanceTimersByTimeAsync(20); });
    }
  }
  /** How far the middle of a row is from the middle of the list; 0 also where the list ends before that. */
  offCentre(id: string) {
    const at = this.rows().at.get(id);
    if (!at) return Infinity;
    return Math.abs(this.offset - this.clamp(at.y + at.height / 2 - this.height / 2));
  }
}
