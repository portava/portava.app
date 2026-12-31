/**
 * MemoryTypePicker — §4 `MemoryType` on the Memory composer (census H40).
 *
 * Renders NOTHING until GET /api/memory-types answers `enabled: true`: while
 * memory_type_enabled is off the server refuses a type, and a picker for a
 * choice that would be refused is not offered. A failed check is treated the
 * same way — the composer works exactly as it did before this existed.
 *
 * One chip per type; tapping the selected chip clears it. "Not chosen" on a new
 * Memory means the server's default (MOMENT, open owner question Q-H40), and the
 * hint says so; on an existing Memory it means "no type".
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { choice, field } from '../../../components/ui/formKit.tsx';
import { fetchMemoryTypes, MEMORY_TYPE_LABELS, type MemoryType } from './memoryCanonical.ts';

/** `enabled` once the server has said so; `types` in the server's order. */
export function useMemoryTypes(): { enabled: boolean; types: MemoryType[]; defaultType: MemoryType | null } {
  const [state, setState] = useState<{ enabled: boolean; types: MemoryType[]; defaultType: MemoryType | null }>({ enabled: false, types: [], defaultType: null });
  useEffect(() => {
    let cancelled = false;
    void fetchMemoryTypes().then((r) => {
      if (cancelled || !r.ok) return;
      setState({ enabled: r.enabled && r.types.length > 0, types: r.types, defaultType: r.defaultType });
    });
    return () => { cancelled = true; };
  }, []);
  return state;
}

export function MemoryTypePicker({
  value, onChange, disabled = false, mode,
}: {
  value: MemoryType | null;
  onChange: (next: MemoryType | null) => void;
  disabled?: boolean;
  /** `create`: not chosen = the server's default. `edit`: not chosen = no type. */
  mode: 'create' | 'edit';
}) {
  const { enabled, types, defaultType } = useMemoryTypes();
  if (!enabled) return null;
  return (
    <View style={s.section} testID="memory-type-picker">
      <Text style={field.label}>What kind of memory is this?</Text>
      <View style={choice.row}>
        {types.map((type) => {
          const active = value === type;
          return (
            <Pressable
              key={type}
              onPress={() => onChange(active ? null : type)}
              disabled={disabled}
              style={({ pressed }) => [choice.chip, active && choice.on, disabled && s.off, pressed && choice.pressed]}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }} aria-checked={active}
              accessibilityLabel={MEMORY_TYPE_LABELS[type]}
              testID={`memory-type-${type}`}
            >
              <Text style={[choice.text, active && choice.textOn]}>{MEMORY_TYPE_LABELS[type]}</Text>
            </Pressable>
          );
        })}
      </View>
      {value === null ? (
        <Text style={field.hint} testID="memory-type-hint">
          {mode === 'create' && defaultType
            ? `Not chosen: it will be saved as ${MEMORY_TYPE_LABELS[defaultType]}.`
            : 'Not chosen.'}
        </Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  section: { gap: 10 },
  off: { opacity: 0.5 },
});
