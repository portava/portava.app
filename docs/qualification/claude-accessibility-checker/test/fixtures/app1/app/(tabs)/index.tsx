import React from 'react';
import { View } from 'react-native';
import * as N from '../../src/components/names';
import * as W from '../../src/components/wrappers';
import * as S from '../../src/components/states';
import * as G from '../../src/components/gestures';
import { UsesDynamic, LoadsLate, LockRow } from '../../src/components/dynamic';
import { Excluded } from '../../src/components/BuddyCard';

export default function Pulse(p: any) {
  return (
    <View>
      <N.ExplicitName onClose={p.a} /><N.InheritedText go={p.a} /><N.InheritedImageLabel go={p.a} /><N.IconOnly /><N.IconOnlyTouchable /><N.EmptyLabel />
      <N.StarOnly /><N.HiddenTextOnly /><N.HiddenDecoration /><N.BusyLosesName busy={p.b} /><N.BusyKeepsName busy={p.b} />
      <N.SwitchNamed /><N.SwitchUnnamed /><N.InputLabelled /><N.InputPlaceholder /><N.InputBare />
      <W.UsesIconButton /><W.UsesLeaky /><W.UsesSwallows /><W.UsesRest /><W.CardSwallows /><W.CardOpen /><W.SheetNested /><W.SheetSibling /><W.ModalInsidePressable />
      <S.UsesStates /><S.DisabledSilently /><S.DisabledNatively /><S.SilentError error={p.e} /><S.SpokenError error={p.e} />
      <G.DragOnly /><G.DragWithAction /><G.DragWithButtons /><G.LongPressOnly /><UsesDynamic /><LoadsLate /><LockRow on={p.b} /><Excluded />
    </View>
  );
}
