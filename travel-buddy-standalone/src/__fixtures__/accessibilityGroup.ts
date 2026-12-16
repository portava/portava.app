import { expect } from '@jest/globals';
import type { screen } from '@testing-library/react-native';

/** A successful label lookup alone can still find a child of a grouped press target. */
export function expectSeparateAction(button: ReturnType<typeof screen.getByText>) {
  expect(button.props.accessible).toBe(true);
  for (let ancestor = button.parent; ancestor; ancestor = ancestor.parent) {
    expect(ancestor.props.accessible).not.toBe(true);
  }
}
