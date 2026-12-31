import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Save } from 'lucide-react-native';
import { AdminButton, AdminError, AdminField, AdminLoading, AdminPage, AdminPanel, AdminScroll, AdminSection, adminLook } from '../../src/components/admin/AdminKit';
import { fetchTrustSettings, updateTrustSetting, type TrustSettingKey } from '../../src/services/trustAdmin';
import { ReportQueueGate, FocusedAdminRecord, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest.ts';

interface SettingSection {
  title: string;
  keys: TrustSettingKey[];
  description?: string;
}

const SECTIONS: SettingSection[] = [
  {
    title: 'Category weights',
    description: 'Contribution of each category to the overall score (should sum to 1.0)',
    keys: [
      'weight_plan_attendance', 'weight_host_quality', 'weight_communication',
      'weight_respect_safety', 'weight_location_honesty', 'weight_content_quality',
      'weight_community_value', 'weight_guide_accuracy', 'weight_passport_auth',
    ],
  },
  {
    title: 'Decay and score levels',
    description: 'Controls how fast old events lose weight and what scores map to each public level',
    keys: [
      'decay_half_life_days',
      'level_building_trust', 'level_reliable', 'level_trusted',
      'level_highly_trusted', 'level_city_trusted',
    ],
  },
  {
    title: 'Daily and weekly caps',
    description: 'Max events counted per day/week per action type',
    keys: [
      'daily_cap_plan_attend', 'daily_cap_guide_verify', 'daily_cap_gem_save',
      'weekly_cap_plan_attend', 'weekly_cap_guide_verify', 'weekly_cap_gem_save',
    ],
  },
  {
    title: 'Gaming detection',
    description: 'Thresholds for flagging suspicious behaviour patterns',
    keys: [
      'gaming_checkin_cluster_limit',
      'gaming_mutual_rate_threshold',
      'gaming_rapid_jump_points',
    ],
  },
];

const KEY_LABELS: Record<TrustSettingKey, string> = {
  weight_plan_attendance:    'Plan attendance',
  weight_host_quality:       'Host quality',
  weight_communication:      'Communication',
  weight_respect_safety:     'Respect and safety',
  weight_location_honesty:   'Location honesty',
  weight_content_quality:    'Content quality',
  weight_community_value:    'Community value',
  weight_guide_accuracy:     'Guide accuracy',
  weight_passport_auth:      'Passport authenticity',
  decay_half_life_days:      'Half-life (days)',
  level_building_trust:      'Building trust from',
  level_reliable:            'Reliable from',
  level_trusted:             'Trusted from',
  level_highly_trusted:      'Highly trusted from',
  level_city_trusted:        'City trusted from',
  daily_cap_plan_attend:     'Daily: plan attended',
  daily_cap_guide_verify:    'Daily: guide verified',
  daily_cap_gem_save:        'Daily: gem saved',
  weekly_cap_plan_attend:    'Weekly: plan attended',
  weekly_cap_guide_verify:   'Weekly: guide verified',
  weekly_cap_gem_save:       'Weekly: gem saved',
  gaming_checkin_cluster_limit:  'Cluster limit',
  gaming_mutual_rate_threshold:  'Mutual rate threshold',
  gaming_rapid_jump_points:      'Rapid jump points',
};

function SettingRow({
  settingKey,
  value,
  saving,
  blocked,
  onSave,
}: {
  settingKey: TrustSettingKey;
  value: number;
  saving: boolean;
  blocked: boolean;
  onSave: (v: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const label = KEY_LABELS[settingKey];
  const dirty = draft !== String(value);

  return (
    <View style={look.setting}>
      <View style={look.field}>
        <AdminField label={label}
          value={draft}
          editable={!blocked}
          onChangeText={setDraft}
          keyboardType="decimal-pad"
          selectTextOnFocus
        />
        <Text style={adminLook.code}>{settingKey}</Text>
      </View>
      {dirty && (
        <AdminButton tone="primary" icon={Save} label="Save" accessibilityLabel={`Save. ${label}`} busy={saving} style={look.save}
            onPress={() => {
              const typed = draft.trim().replace(',', '.'), n = Number(typed); // a keypad has one of the two, by its region
              if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(typed) || !Number.isFinite(n)) { Alert.alert('There was a problem', 'Please enter a valid number'); return; }
              onSave(n);
            }}
            disabled={blocked}
        />
      )}
    </View>
  );
}

export default function TrustSettingsScreen() {
  return <ReportQueueGate queue={SettingsPage}/>;
}
function SettingsPage({operator}:ReportQueueProps) {
  return <FocusedAdminRecord operator={operator}>{context=><SettingsEditor context={context}/>}</FocusedAdminRecord>;
}
function SettingsEditor({context}: {context: Required<OwnedApiContext>}) {
  const [settings, setSettings] = useState<Record<TrustSettingKey,number> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<TrustSettingKey | null>(null);
  const busy = useRef(false);
  const load = useCallback(async () => {
    if (busy.current || !context.isCurrent()) return;
    busy.current=true;
    setLoading(true);
    setError(null);
    try {
      const result=await fetchTrustSettings(context);
      if (context.isCurrent()) setSettings(result.settings);
    } catch {
      if (context.isCurrent()) setError('Unable to load settings. Check your access and try again.');
    } finally {
      busy.current=false;
      if (context.isCurrent()) setLoading(false);
    }
  },[context]);
  useEffect(()=>{ void load(); },[load]);

  const onSave = async (key: TrustSettingKey, value: number) => {
    if (busy.current || !settings || !context.isCurrent()) return;
    busy.current=true;
    setSaving(key);
    try {
      const result = await updateTrustSetting(key,value,context);
      if (!context.isCurrent()) return;
      setSettings(result.settings);
      Alert.alert('Saved', `${KEY_LABELS[key]} updated to ${result.updated.value}`);
    } catch {
      if (context.isCurrent()) {
        setSettings(null);
        setError('Unable to confirm this edit. Reload current settings before trying again.');
      }
    } finally {
      busy.current=false;
      if (context.isCurrent()) setSaving(null);
    }
  };

  return (
    <AdminPage title="Trust settings" subtitle="For the whole engine. Changes take effect on the next score recalculation." onBack={() => returnToPreviousScreen('/profile/edit/connected')}>
      {loading ? <AdminLoading label="Loading the settings" />
        : error || !settings ? <AdminError message={error ?? undefined} onRetry={()=>void load()} retryLabel="Retry" testID="trust-settings-error" /> : (
        <AdminScroll>
          {SECTIONS.map((section) => (
            <AdminSection key={section.title} title={section.title} note={section.description}>
              <AdminPanel style={look.group}>
                {section.keys.map((k) => (
                  <SettingRow
                    key={k}
                    settingKey={k}
                    value={settings[k]}
                    blocked={saving !== null}
                    saving={saving === k}
                    onSave={(v) => onSave(k, v)}
                  />
                ))}
              </AdminPanel>
            </AdminSection>
          ))}
        </AdminScroll>
      )}
    </AdminPage>
  );
}

const look = StyleSheet.create({
  group: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 20 },
  setting: { flexGrow: 1, flexShrink: 1, flexBasis: 270, flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  field: { flex: 1, minWidth: 0, gap: 6 },
  /** Beside the field, not beside its name. */
  save: { marginTop: 28 },
});
