/**
 * SectionErrorBoundary — isolates render failures to a single Discovery section.
 *
 * A throwing section (Hidden Gems, Compass Picks, Trending strip, a category
 * tab, …) renders an inline "Couldn't load this section" fallback with a Retry
 * button instead of taking down the whole screen. The real error + component
 * stack is logged once per failure in development (never re-logged on
 * subsequent renders), so the console shows the root cause without spam.
 *
 * With `fullScreen`, the fallback fills the screen — used as the top-level
 * boundary around the Discovery hub (the "Recoverable Error" screen state).
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { TriangleAlert } from 'lucide-react-native';
import { DiscoveryNotice } from './DiscoveryNotice.tsx';

interface Props {
  /** Section name used in the dev log, e.g. "ForYouTab". */
  label: string;
  /** Render the fallback as a full-screen state instead of an inline strip. */
  fullScreen?: boolean;
  /** The height of what floats above the section: the fallback stands under it. */
  top?: number;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
}

export class SectionErrorBoundary extends React.Component<Props, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    // Log the real error once per failure — componentDidCatch only fires when
    // a render throws, not on every re-render, so this cannot spam.
    if (__DEV__) {
      console.error(
        `[Discovery] section "${this.props.label}" crashed:`,
        error,
        info?.componentStack ?? '',
      );
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false });
  };

  override render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <View
        style={[s.wrap, this.props.fullScreen && s.fullScreen, this.props.top ? { paddingTop: this.props.top + 14 } : null]}
        testID={`section-error-${this.props.label}`}
      >
        <DiscoveryNotice Icon={TriangleAlert} title="Couldn't load this section" body="Something went wrong here. The rest of Discover still works."
          action={{ label: 'Retry', onPress: this.handleRetry }} />
      </View>
    );
  }
}

const s = StyleSheet.create({
  wrap: { marginVertical: 14 },
  fullScreen: { flex: 1, justifyContent: 'center', marginVertical: 0 },
});

export default SectionErrorBoundary;
