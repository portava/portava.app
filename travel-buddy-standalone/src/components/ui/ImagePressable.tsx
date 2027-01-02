import React, { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, View, type PressableProps, type ViewProps } from 'react-native';

interface Retry {
  label: string;
  run: () => void;
}
type Register = (action: Retry) => () => void;
const RetryContext = createContext<Register | null>(null);

/**
 * A native button groups its descendants into one screen-reader stop. Put a
 * failed thumbnail's retry on that same stop, keeping ordinary activation for
 * the card. Each card has one thumbnail and owns only its own retry.
 */
export function ImagePressable(props: PressableProps) {
  const grouped = !props.disabled && props.accessible !== false;
  const [register, actions] = useRetryOnStop(props, grouped);
  return (
    <RetryContext.Provider value={register}>
      <Pressable {...props} accessible={grouped} {...actions} />
    </RetryContext.Provider>
  );
}

/** The same for a card that is read out as one and opens nothing. */
export function ImageGroup(props: ViewProps) {
  const [register, actions] = useRetryOnStop(props, true);
  return (
    <RetryContext.Provider value={register}>
      <View {...props} accessible {...actions} />
    </RetryContext.Provider>
  );
}

function useRetryOnStop(props: Pick<ViewProps, 'accessibilityActions' | 'onAccessibilityAction'>, grouped: boolean) {
  const [retry, setRetry] = useState<Retry | null>(null);
  const register = useCallback<Register>((action) => {
    setRetry(action);
    return () => setRetry(current => current === action ? null : current);
  }, []);
  const actions: typeof props = {
    accessibilityActions: grouped && retry
      ? [...(props.accessibilityActions ?? []), { name: 'retryImage', label: retry.label }]
      : props.accessibilityActions,
    onAccessibilityAction: grouped && retry ? event => {
      if (event.nativeEvent.actionName === 'retryImage') retry.run();
      else props.onAccessibilityAction?.(event);
    } : props.onAccessibilityAction,
  };
  return [grouped ? register : null, actions] as const;
}

/** Mount only for the lifetime of one failed image attempt. */
export function ImageRetryButton({ onRetry, label, ...props }: Omit<PressableProps, 'onPress'> & {
  onRetry: () => void;
  label: string;
}) {
  const register = useContext(RetryContext);
  const current = useRef<Retry | null>(null);
  useLayoutEffect(() => {
    // A delayed action after a viewer change or a recycled list row must
    // never evict the current viewer's cache or reopen a retired image.
    const action: Retry = { label, run: () => {
      if (current.current !== action) return;
      current.current = null;
      onRetry();
    } };
    current.current = action;
    const dispose = register?.(action);
    return () => { current.current = null; dispose?.(); };
  }, [register, label, onRetry]);

  return (
    <Pressable {...props} accessibilityLabel={label} accessibilityRole="button"
      onPress={event => { event?.stopPropagation?.(); current.current?.run(); }} />
  );
}
