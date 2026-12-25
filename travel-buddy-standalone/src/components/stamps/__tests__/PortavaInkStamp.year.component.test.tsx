import React from 'react';
import { render } from '@testing-library/react-native';

it('carries the year in which it is pressed', async () => {
  jest.useFakeTimers({ now: new Date('2031-05-04T10:00:00Z') });
  try {
    const { PortavaInkStamp } = require('../PortavaInkStamp.tsx') as typeof import('../PortavaInkStamp.tsx');
    const view = await render(<PortavaInkStamp animatedStyle={{}} theme="Beach" size={160} />);
    expect(JSON.stringify(view.toJSON())).toContain('PORTAVA · BEACH · 2031');
  } finally { jest.useRealTimers(); }
});
