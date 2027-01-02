/**
 * ContributionCard — the §20 Contribution reputation card (TABLE 21).
 *
 * Renders the traveler's POSITIVE contribution standing: contributor level,
 * accepted intel contributions, confirmations, hidden gems surfaced, and top
 * areas of expertise. It is a PURE, prop-driven component — all fetching and
 * normalisation happen upstream (passportContributions.ts), so the card can be
 * rendered from either the reputation route or the projection credentials
 * fallback with identical output, and unit-tested with no network.
 *
 * HARD RULES honoured here (§20):
 *   • Only positive, organic reputation is shown. There is no field for paid /
 *     purchased contributions, so paid activity can never appear as boosting
 *     confidence — the closed `ContributionProjection` shape has no such key.
 *   • No private moderation data (report-against-user counts, rejections, flags,
 *     safety history) — the card reads only the whitelisted TABLE-21 fields.
 *
 * Colour is never the only signal: every number carries its text label (§27).
 * On ink, like the covers of the passport, with the counts in large print.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { PassportSecurityPattern } from '../../components/passport/PassportSecurityPattern.tsx';
import { BookFacts, type BookFact } from './book.tsx';
import {
  hasContributionSignal,
  type ContributionProjection,
} from '../../services/passportContributions.ts';

export interface ContributionCardProps {
  /** Already-normalised, privacy-filtered contribution reputation, or null. */
  data: ContributionProjection | null;
  /** Optional test seam / layout override. */
  testID?: string;
}

/**
 * The §20 card. Returns null when there is no positive signal to show, so the
 * caller can render it unconditionally.
 */
export function ContributionCard({ data, testID }: ContributionCardProps) {
  if (!hasContributionSignal(data)) return null;
  const c = data as ContributionProjection;

  const facts: BookFact[] = [];
  if ((c.acceptedReports ?? 0) > 0) {
    // TABLE 21 "accepted reports" = accepted intel contributions. Labelled
    // "Accepted tips" for travelers so it reads as a positive contribution
    // metric, never confusable with moderation reports.
    facts.push({ value: c.acceptedReports as number, label: 'Accepted tips' });
  }
  if ((c.confirmations ?? 0) > 0) facts.push({ value: c.confirmations as number, label: 'Confirmations' });
  if ((c.hiddenGems ?? 0) > 0) facts.push({ value: c.hiddenGems as number, label: 'Hidden gems' });

  return (
    <View style={s.card} testID={testID ?? 'contribution-card'} accessibilityLabel="Contributions">
      <PassportSecurityPattern color="#3C3C43" size={380} />
      <Text accessibilityRole="header" style={s.title}>Contributions</Text>
      {c.level ? (
        <Text style={s.level}>{c.level}</Text>
      ) : (
        <Text style={s.lead}>What you&apos;ve added to Rumazi</Text>
      )}

      {facts.length > 0 ? <BookFacts onInk facts={facts} style={s.facts} /> : null}

      {/* Top expertise */}
      {c.topExpertise.length > 0 ? (
        <View style={s.expertise}>
          <Text style={s.expertiseTitle}>Top expertise</Text>
          <View style={s.chips}>
            {c.topExpertise.slice(0, 6).map((area) => (
              <View key={area} style={s.chip} accessibilityLabel={`Expertise: ${area}`}>
                <Text style={s.chipText}>{area}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: 12, marginTop: 34, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink, padding: 22 },
  title: { ...voice.card, color: brand.paper },
  level: { ...displayText(42), color: brand.accent, marginTop: 4 },
  lead: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25, color: '#E4E4E8', marginTop: 4 },
  facts: { marginTop: 22 },
  expertise: { marginTop: 22, gap: 10 },
  expertiseTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderRadius: 19, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.inkLine },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
});

export default ContributionCard;
