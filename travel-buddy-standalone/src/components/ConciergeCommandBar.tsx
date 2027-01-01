/**
 * ConciergeCommandBar — "Ask Telegraph" input + prompt chips + response cards.
 *
 * Appears on Trip Detail and Trip Plan pages.
 * Responses appear as AI cards. A suggestion, and each button under them, opens
 * the page's own form filled in (`onStep`): nothing is added until it is saved there.
 * Auth token is obtained internally by the intelligence service.
 */
import React, { useState, useRef, useEffect, forwardRef, useImperativeHandle } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { NavigationRouteContext } from '@react-navigation/native';
import { singleQueryText } from '../lib/routeParams.ts';
import { ArrowUp, ChevronDown, ChevronUp, Plus } from 'lucide-react-native';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { SIDE, tripCard } from '../features/trips/shared/tripLook.tsx';
import { sendConciergeCommand, confirmCommandAction } from '../services/intelligence.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { spokenValue } from '../lib/spokenValue.ts';

const PROMPT_CHIPS = [
  'Plan tonight',
  'Fill free time',
  'Find food',
  'Find nightlife',
  'Create meetup',
  'Fix conflicts',
  'Add to plan',
  "What's missing?",
];

export interface ConciergeCommandBarHandle {
  focus: () => void;
  /** `day`: the day the question is about; a form opened from the answer starts on it. */
  ask: (prompt: string, meetup?: { meetupId: string; meetupTime?: string; meetupLocation?: string }, day?: string) => boolean;
}

/** What a button under an answer asks the page to open. */
export interface TelegraphStep {
  kind: string;
  title?: string;
  category?: string;
  action?: string;
  day?: string;
  /** Called when what the form was for has been created. */
  made: () => void;
}

interface ConciergeCommandBarProps {
  tripId: string;
  destination?: string;
  compact?: boolean;
  /** Opens the form for a step. False when it cannot be opened here. */
  onStep?: (step: TelegraphStep) => boolean;
}

interface ProposedAction {
  id: string;
  label: string;
  kind: string;
  params: Record<string, string>;
  requires_confirmation: boolean;
}

interface CommandResponse {
  commandId: string;
  intent: string;
  summary: string;
  suggestions: Array<{ title: string; reason: string; category: string; estimatedTime: string; priceLevel: string }>;
  proposedActions: ProposedAction[];
}

export const ConciergeCommandBar = forwardRef<ConciergeCommandBarHandle, ConciergeCommandBarProps>(
function ConciergeCommandBar({ tripId, destination, compact: _compact = false, onStep }, ref) {
  const local = useLocalSearchParams<{
    telegraphPrompt?: string;
    telegraphMeetupId?: string;
    telegraphMeetupTime?: string;
    telegraphMeetupLocation?: string;
  }>();
  const route = React.useContext(NavigationRouteContext)?.params;
  const query = (key: keyof typeof local) => singleQueryText(route, key, local[key]);
  const prompt = query('telegraphPrompt');
  const meetupId = query('telegraphMeetupId');
  const meetupTime = query('telegraphMeetupTime');
  const meetupLocation = query('telegraphMeetupLocation');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<CommandResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [askedDay, setAskedDay] = useState<string | null>(null);
  const inputRef = useRef<TextInput>(null);
  const lastHandledPrompt = useRef<string | undefined>(undefined);

  const submit = React.useCallback(async (
    query: string,
    meetupOpts?: { meetupId?: string; meetupTime?: string; meetupLocation?: string }, day?: string,
  ) => {
    if (!query.trim() || loading) return;
    setLoading(true);
    setError(null);
    setResponse(null);
    setAskedDay(day ?? null);
    setText('');
    inputRef.current?.blur();

    const res = await sendConciergeCommand(query.trim(), { tripId, destination, ...meetupOpts });
    setLoading(false);

    if (!res.ok || !res.data) {
      setError(errorCopy(res.error, 'Telegraph is unavailable. Please try again.'));
      return;
    }
    setResponse(res.data);
    setExpanded(true);
  }, [tripId, destination, loading]);

  const ask = React.useCallback<ConciergeCommandBarHandle['ask']>((question, meetup, day) => {
    if (!question.trim() || loading || text.trim()) return false;
    void submit(question, meetup, day);
    return true;
  }, [loading, text, submit]);
  useImperativeHandle(ref, () => ({
    focus: () => { inputRef.current?.focus(); },
    ask,
  }));

  // Consume a link once, including when the user's draft takes priority. Clearing the input should never send a deferred command.
  useEffect(() => {
    if (!prompt || meetupId === null || meetupTime === null || meetupLocation === null) return;
    const key = JSON.stringify([prompt, meetupId, meetupTime, meetupLocation]);
    if (lastHandledPrompt.current === key) return;
    lastHandledPrompt.current = key;
    ask(prompt, meetupId ? {meetupId, meetupTime, meetupLocation} : undefined);
  }, [prompt, meetupId, meetupTime, meetupLocation, ask]);

  function open(action: ProposedAction | undefined, step: Omit<TelegraphStep, 'made'>) {
    if (!response) return;
    const { commandId } = response;
    // Kept with the answer only once the plan or meetup really exists.
    const made = () => { if (action) void confirmCommandAction(commandId, action.id); };
    if (!onStep?.({ day: askedDay ?? undefined, ...step, made })) {
      Alert.alert('Not possible right now', step.kind === 'add_to_plan'
        ? 'This plan is still loading, or you may only look at it.'
        : 'This cannot be opened here right now. Please try again.');
    }
  }

  function handleActionTap(action: ProposedAction) {
    if (action.kind === 'ask_followup') {
      setResponse(null);
      inputRef.current?.focus();
      return;
    }
    open(action, { kind: action.kind, title: action.params.title, category: action.params.category, action: action.params.action });
  }

  function handleSuggestionTap(sg: CommandResponse['suggestions'][number]) {
    open(response?.proposedActions.find((a) => a.kind === 'add_to_plan'), { kind: 'add_to_plan', title: sg.title, category: sg.category });
  }

  return (
    // No keyboard wrapper: the page's list makes the room, and inside a list a wrapper would grow without end.
    <View>
      <View style={s.wrap}>
        {/* Header */}
        <View style={s.header}>
          <Text accessibilityRole="header" style={s.title}>Ask Telegraph</Text>
          {response && (
            <Pressable onPress={() => setExpanded((e) => !e)} style={({ pressed }) => [s.round, pressed && s.pressed]} accessibilityRole="button"
              accessibilityLabel={expanded ? 'Collapse response' : 'Expand response'} accessibilityState={{ expanded }} aria-expanded={expanded}>
              {expanded ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
            </Pressable>
          )}
        </View>

        {/* Input row */}
        <View style={s.inputRow}>
          <TextInput
            ref={inputRef}
            style={s.input}
            value={text}
            onChangeText={setText}
            placeholder="Plan tonight, find food, fill free time…" accessibilityLabel="Ask Telegraph"
            placeholderTextColor={brand.secondary}
            onSubmitEditing={() => submit(text)}
            returnKeyType="send"
            maxLength={500}
            multiline={false}
          />
          <Pressable
            style={({ pressed }) => [s.sendBtn, !text.trim() && !loading && s.sendOff, pressed && s.pressed]}
            accessibilityRole="button" accessibilityLabel="Send request to Telegraph"
            accessibilityState={{ busy: loading }}
            onPress={() => { void submit(text); }}
            disabled={!text.trim() || loading}
            hitSlop={6}
          >
            {loading ? <ActivityIndicator size="small" color={brand.paper} /> : <ArrowUp size={24} strokeWidth={2.5} color={text.trim() ? brand.paper : brand.secondary} />}
          </Pressable>
        </View>

        {/* Prompt chips */}
        {!response && !loading && (
          <View style={s.chipRow}>
            {PROMPT_CHIPS.map((chip) => (
              <Pressable accessibilityRole="button" key={chip} style={({ pressed }) => [s.chip, pressed && s.pressed]} onPress={() => submit(chip)}>
                <Text style={s.chipText}>{chip}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* Error state */}
        {error && !loading && (
          <View style={s.errorBox}>
            <Text style={s.errorText}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={() => setError(null)} style={s.textButton}><Text style={s.retryText}>Dismiss</Text></Pressable>
          </View>
        )}

        {/* Loading */}
        {loading && (
          <View style={s.loadBox}>
            <ActivityIndicator size="small" color={brand.ink} />
            <Text style={s.loadText}>Telegraph is thinking…</Text>
          </View>
        )}

        {/* Response card */}
        {response && expanded && !loading && (
          <ResponseCard
            response={response}
            onActionTap={handleActionTap}
            onSuggestionTap={handleSuggestionTap}
            onDismiss={() => setResponse(null)}
          />
        )}
      </View>

    </View>
  );
});

function ResponseCard({
  response, onActionTap, onSuggestionTap, onDismiss,
}: {
  response: CommandResponse;
  onActionTap: (a: ProposedAction) => void;
  onSuggestionTap: (sg: CommandResponse['suggestions'][number]) => void;
  onDismiss: () => void;
}) {
  return (
    <View style={rc.wrap}>
      <Text style={rc.aiText}>Telegraph</Text>
      <Text style={rc.summary}>{response.summary}</Text>

      {response.suggestions.length > 0 && (
        <View style={rc.sugList}>
          {response.suggestions.map((sg, i) => (
            <Pressable key={i} style={({ pressed }) => [rc.sugRow, pressed && s.pressed]} onPress={() => onSuggestionTap(sg)} accessibilityRole="button"
              accessibilityLabel={`Add ${sg.title} to the plan. ${sg.reason}`} accessibilityValue={spokenValue([sg.estimatedTime, sg.priceLevel].filter(Boolean).join(', '))}>
              <View style={{ flex: 1 }}>
                <Text style={rc.sugTitle} numberOfLines={2}>{sg.title}</Text>
                <Text style={rc.sugReason} numberOfLines={3}>{sg.reason}</Text>
                <Text style={rc.sugMeta}>{[sg.estimatedTime, sg.priceLevel].filter(Boolean).join(', ')}</Text>
              </View>
              <Plus size={22} strokeWidth={2.4} color={brand.ink} style={rc.sugAdd} />
            </Pressable>
          ))}
        </View>
      )}

      {response.proposedActions.length > 0 && (
        <View style={rc.actionRow}>
          {response.proposedActions.map((a, at) => (
            <Pressable
              key={a.id} accessibilityRole="button" accessibilityLabel={a.label}
              style={({ pressed }) => [rc.actionBtn, at === 0 && rc.actionFirst, pressed && s.pressed]}
              onPress={() => onActionTap(a)}
            >
              <Text style={[rc.actionText, at === 0 && rc.actionFirstText]}>{a.label}</Text>
            </Pressable>
          ))}
        </View>
      )}

      <Pressable style={s.textButton} accessibilityRole="button" onPress={onDismiss}>
        <Text style={rc.dismissText}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: 34, paddingHorizontal: SIDE },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  title: { ...voice.section, color: brand.ink, flex: 1 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, padding: 6, paddingLeft: 20, borderRadius: 32, backgroundColor: brand.soft },
  input: { flex: 1, minWidth: 0, minHeight: 52, paddingVertical: 12, fontSize: 17, letterSpacing: -0.3, color: brand.ink },
  sendBtn: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  sendOff: { backgroundColor: brand.paper },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip: { ...tripCard.button, paddingHorizontal: 16, backgroundColor: brand.soft },
  chipText: tripCard.buttonText,
  errorBox: { marginTop: 14, padding: 18, borderRadius: corner.tile, backgroundColor: brand.tint },
  errorText: tripCard.title,
  textButton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  retryText: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
  loadBox: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 18 },
  loadText: tripCard.body,
});

const rc = StyleSheet.create({
  wrap: { marginTop: 14, padding: 20, paddingBottom: 12, borderRadius: corner.card, backgroundColor: brand.soft },
  aiText: { ...tripCard.detail, marginTop: 0, fontWeight: '600' },
  summary: { fontSize: 20, lineHeight: 27, fontWeight: '600', letterSpacing: -0.5, color: brand.ink, marginTop: 4 },
  sugList: { marginTop: 16, gap: 8 },
  sugRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 20, backgroundColor: brand.paper },
  sugAdd: { alignSelf: 'center' },
  sugTitle: tripCard.title,
  sugReason: { ...tripCard.body, marginTop: 2 },
  sugMeta: tripCard.detail,
  actionRow: { ...tripCard.buttons, marginTop: 16 },
  actionBtn: { ...tripCard.button, minHeight: 48, borderRadius: 24 },
  actionFirst: tripCard.buttonInk,
  actionText: tripCard.buttonText,
  actionFirstText: tripCard.buttonInkText,
  dismissText: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
});
