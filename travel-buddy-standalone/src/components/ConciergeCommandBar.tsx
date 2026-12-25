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
  View, Text, TextInput, Pressable, ScrollView, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { NavigationRouteContext } from '@react-navigation/native';
import { singleQueryText } from '../lib/routeParams.ts';
import { Zap, ChevronDown, ChevronUp, Sparkles, Plus } from 'lucide-react-native'; import { Send } from './icons/directional.tsx';
import { color, space, radius, type as t, icon, avatar, dot} from '../theme/tokens.ts';
import { sendConciergeCommand, confirmCommandAction } from '../services/intelligence.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { tr } from '../i18n/index.ts'; import { dotted } from '../lib/inLine.ts';

const PROMPT_CHIPS = [ // `command` is what the server reads, the same in every language
  { command: 'Plan tonight', label: tr('compass.planTonight') }, // i18n-ignore: the command
  { command: 'Fill free time', label: tr('compass.fillFreeTime') }, // i18n-ignore: the command
  { command: 'Find food', label: tr('compass.findFood') }, // i18n-ignore: the command
  { command: 'Find nightlife', label: tr('compass.findNightlife') }, // i18n-ignore: the command
  { command: 'Create meetup', label: tr('compass.createMeetup') }, // i18n-ignore: the command
  { command: 'Fix conflicts', label: tr('compass.fixConflicts') }, // i18n-ignore: the command
  { command: 'Add to plan', label: tr('compass.addToPlan') }, // i18n-ignore: the command
  { command: "What's missing?", label: tr('compass.whatsMissing') }, // i18n-ignore: the command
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
      setError(errorCopy(res.error, tr('compass.telegraphUnavailablePleaseTryAgain')));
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
      Alert.alert(tr('compass.notPossibleRightNow'), step.kind === 'add_to_plan'
        ? tr('compass.planLoadingOrViewOnly')
        : tr('compass.cannotBeOpenedHere'));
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
          <View style={s.icon}><Zap size={12} color={color.signal} fill={color.signal} /></View>
          <Text style={s.title}>{tr('compass.askTelegraph')}</Text>
          {response && (
            <Pressable onPress={() => setExpanded((e) => !e)} hitSlop={8} accessibilityRole="button"
              accessibilityLabel={expanded ? tr('compass.collapseResponse') : tr('compass.expandResponse')} accessibilityState={{ expanded }}>
              {expanded ? <ChevronUp size={15} color={color.mute} /> : <ChevronDown size={15} color={color.mute} />}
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
            placeholder={tr('compass.planTonightFindFoodFillFreeTime')}
            placeholderTextColor={color.faint}
            onSubmitEditing={() => submit(text)}
            returnKeyType="send"
            maxLength={500}
            multiline={false}
          />
          <Pressable
            style={[s.sendBtn, (!text.trim() || loading) && { opacity: 0.4 }]}
            accessibilityRole="button" accessibilityLabel={tr('compass.sendRequestToTelegraph')}
            accessibilityState={{ busy: loading }}
            onPress={() => { void submit(text); }}
            disabled={!text.trim() || loading}
            hitSlop={6}
          >
            {loading ? <ActivityIndicator size="small" color={color.onInk} /> : <Send size={14} color={color.onInk} />}
          </Pressable>
        </View>

        {/* Prompt chips */}
        {!response && !loading && (
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
            {PROMPT_CHIPS.map((chip) => (
              <Pressable key={chip.command} style={s.chip} onPress={() => submit(chip.command)}>
                <Text style={s.chipText}>{chip.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {/* Error state */}
        {error && !loading && (
          <View style={s.errorBox}>
            <Text style={s.errorText}>{error}</Text>
            <Pressable onPress={() => setError(null)}><Text style={s.retryText}>{tr('common.dismiss')}</Text></Pressable>
          </View>
        )}

        {/* Loading */}
        {loading && (
          <View style={s.loadBox}>
            <ActivityIndicator size="small" color={color.signal} />
            <Text style={s.loadText}>{tr('compass.telegraphIsThinking')}</Text>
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
      <View style={rc.aiLabel}>
        <Sparkles size={10} color={color.signal} />
        <Text style={rc.aiText}>{tr('compass.telegraph')}</Text>
      </View>
      <Text style={rc.summary}>{response.summary}</Text>

      {response.suggestions.length > 0 && (
        <View style={rc.sugList}>
          {response.suggestions.map((sg, i) => (
            <Pressable key={i} style={rc.sugRow} onPress={() => onSuggestionTap(sg)} accessibilityRole="button"
              accessibilityLabel={tr('compass.addSuggestionToPlan', { title: sg.title, reason: sg.reason })}>
              <View style={rc.sugDot} />
              <View style={{ flex: 1 }}>
                <Text style={rc.sugTitle} numberOfLines={1}>{sg.title}</Text>
                <Text style={rc.sugReason} numberOfLines={2}>{sg.reason}</Text>
                <Text style={rc.sugMeta}>{dotted(sg.estimatedTime, sg.priceLevel)}</Text>
              </View>
              <Plus size={16} color={color.signal} style={rc.sugAdd} />
            </Pressable>
          ))}
        </View>
      )}

      {response.proposedActions.length > 0 && (
        <View style={rc.actionRow}>
          {response.proposedActions.map((a) => (
            <Pressable
              key={a.id} accessibilityRole="button" accessibilityLabel={a.label}
              style={rc.actionBtn}
              onPress={() => onActionTap(a)}
            >
              <Text style={rc.actionText}>{a.label}</Text>
            </Pressable>
          ))}
        </View>
      )}

      <Pressable style={rc.dismiss} accessibilityRole="button" onPress={onDismiss} hitSlop={8}>
        <Text style={rc.dismissText}>{tr('common.dismiss')}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, marginHorizontal: space.lg, marginTop: space.xl, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
  icon: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: '#FFF0EE', alignItems: 'center', justifyContent: 'center' },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 13, flex: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm },
  input: { flex: 1, minWidth: 0, backgroundColor: color.paper, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: 9, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, fontSize: 13 },
  sendBtn: { width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  chipRow: { paddingHorizontal: space.lg, gap: space.sm, paddingBottom: space.md },
  chip: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.paper, borderWidth: 1, borderColor: color.haze },
  chipText: { ...t.small, color: color.ink, fontSize: 12, fontWeight: '600' },
  errorBox: { margin: space.lg, backgroundColor: '#FFF0EE', borderRadius: radius.sm, padding: space.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  errorText: { ...t.small, color: color.signal, flex: 1, fontSize: 12 },
  retryText: { ...t.small, color: color.signal, fontWeight: '700' },
  loadBox: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg, paddingTop: 0 },
  loadText: { ...t.small, color: color.mute, fontSize: 12 },
});

const rc = StyleSheet.create({
  wrap: { margin: space.lg, marginTop: 0, backgroundColor: color.paper, borderRadius: radius.sm, borderWidth: 1, borderColor: color.haze, padding: space.md },
  aiLabel: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: space.sm },
  aiText: { ...t.stamp, fontFamily: 'Courier', color: color.signal, fontSize: 10, letterSpacing: 0.8, fontWeight: '700' },
  summary: { ...t.body, color: color.ink, fontSize: 13, lineHeight: 19, marginBottom: space.md },
  sugList: { gap: 0 },
  sugRow: { flexDirection: 'row', gap: space.sm, paddingVertical: 6, borderTopWidth: 1, borderTopColor: color.haze },
  sugDot: { width: dot.s6, height: dot.s6, borderRadius: dot.s6 / 2, backgroundColor: color.signal, marginTop: 6 },
  sugAdd: { alignSelf: 'center' },
  sugTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  sugReason: { ...t.small, color: color.mute, fontSize: 11, lineHeight: 16 },
  sugMeta: { ...t.stamp, fontFamily: 'Courier', color: color.faint, fontSize: 10 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  actionBtn: { paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.signal, backgroundColor: '#FFF0EE', flexDirection: 'row', alignItems: 'center', gap: 4 },
  actionText: { ...t.small, color: color.signal, fontWeight: '700', fontSize: 12, flexShrink: 1 },
  dismiss: { alignSelf: 'flex-end', marginTop: space.sm },
  dismissText: { ...t.small, color: color.faint, fontSize: 11 },
});
