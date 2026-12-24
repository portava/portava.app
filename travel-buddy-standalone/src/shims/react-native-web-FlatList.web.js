/**
 * Web stand-in for react-native-web's FlatList (metro.config.js), for sideways lists on a right-to-left page.
 *
 * The first item is at the right there, and a browser counts scrollLeft from 0 down to minus the width. But
 * react-native-web's list counts from the left: it would leave everything beyond the first screens empty, go to the first
 * item when asked for the fifth, and never tell which item is in view. So it is given every position as the distance
 * from the first item, which is what a list on a phone works with.
 * In a left-to-right language nothing is changed.
 */
import FlatList from 'react-native-web/dist/exports/FlatList/index.js';
import VirtualizedList from 'react-native-web/dist/vendor/react-native/VirtualizedList';
import { isRTL } from '../i18n/core.ts';

if (isRTL()) {
  const list = VirtualizedList.prototype;
  const selectOffset = list._selectOffset;
  list._selectOffset = function (metrics) {
    const offset = selectOffset.call(this, metrics);
    if (!this.props.horizontal) return offset;
    // The place of an item comes with its width, a scroll position without.
    const content = metrics.width === undefined ? null : this._scrollRef?.getInnerViewNode?.();
    return content ? content.offsetWidth - offset - metrics.width : Math.abs(offset);
  };
  for (const name of ['scrollToEnd', 'scrollToIndex', 'scrollToOffset']) {
    const go = list[name];
    list[name] = function (params) {
      const element = this._scrollRef;
      if (!this.props.horizontal || !element?.scrollTo || element.mirrored) return go.call(this, params);
      this._scrollRef = { mirrored: true, scrollTo: ({ x, animated }) => element.scrollTo({ x: -x, animated }) };
      try { return go.call(this, params); } finally { this._scrollRef = element; }
    };
  }
}

export default FlatList;
