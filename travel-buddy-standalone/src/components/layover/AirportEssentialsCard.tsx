/**
 * AirportEssentialsCard — quick-reference card shown on the layover dashboard.
 *
 * Covers: local currency, primary language, tipping custom, and a general
 * in-airport safety tip. Static curated data keyed on ISO-2 country code.
 * Gracefully omits itself when the country isn't in the dataset.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Banknote, Languages, ShieldCheck, Info } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { codeText, countryName as countryAsShown, tr } from '../../i18n/index.ts';

interface AirportEssential {
  currency: string;
  currencyCode: string;
  language: string;
  tipping: string;
  safetyTip: string;
}

const ESSENTIALS: Record<string, AirportEssential> = {
  US: { currency: tr('layover.usDollar'), currencyCode: 'USD', language: 'English', tipping: tr('layover.expectedRestaurantsTaxis1520'), safetyTip: tr('layover.keepBagFrontCrowdedTerminals') },
  GB: { currency: tr('layover.poundSterling'), currencyCode: 'GBP', language: 'English', tipping: tr('layover.customaryRestaurants1015'), safetyTip: tr('layover.mindGapFollowPlatformSafetySignsTube') },
  FR: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'French', tipping: tr('layover.serviceIncludedRoundUpPolite'), safetyTip: tr('layover.pickpocketingCommonCdgUseFrontPockets') },
  DE: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'German', tipping: tr('layover.roundUpBill510'), safetyTip: tr('layover.fraMucEfficientAllow90MinLong') },
  ES: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'Spanish', tipping: tr('layover.notExpected12GoodService'), safetyTip: tr('layover.barcelonaAirportWatchBagsSecurityLanes') },
  IT: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'Italian', tipping: tr('layover.smallChangeLeftTable'), safetyTip: tr('layover.fcoTerminalsSpreadOutAllow30Min') },
  NL: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'Dutch', tipping: tr('layover.roundUp10GreatService'), safetyTip: tr('layover.schipholHasQuietZoneGoodRestDuring') },
  JP: { currency: tr('layover.japaneseYen'), currencyCode: 'JPY', language: 'Japanese', tipping: tr('layover.tippingNotCustomaryDoNotTip'), safetyTip: tr('layover.naritaHanedaFollowGateSignsCarefully') },
  KR: { currency: tr('layover.southKoreanWon'), currencyCode: 'KRW', language: 'Korean', tipping: tr('layover.notCustomaryInAirports'), safetyTip: tr('layover.icnTransitHotelAndShowers') },
  SG: { currency: tr('layover.singaporeDollar'), currencyCode: 'SGD', language: 'English / Mandarin / Malay / Tamil', tipping: tr('layover.notCustomaryServiceChargeIncluded'), safetyTip: tr('layover.changiVerySafeRelaxExploreGardensRooftop') },
  TH: { currency: tr('layover.thaiBaht'), currencyCode: 'THB', language: 'Thai', tipping: tr('layover.smallTipAppreciatedRestaurants2050Thb'), safetyTip: tr('layover.bkkSuvarnabhumiImmigrationQueuesCan') },
  ID: { currency: tr('layover.indonesianRupiah'), currencyCode: 'IDR', language: tr('layover.indonesianBahasa'), tipping: tr('layover.notCustomaryAppreciatedTouristSpots'), safetyTip: tr('layover.baliAirportDpsUseOfficialTaxisFrom') },
  MY: { currency: tr('layover.malaysianRinggit'), currencyCode: 'MYR', language: 'Malay / English', tipping: tr('layover.notExpectedServiceChargeOftenAdded'), safetyTip: tr('layover.klia2SeparateTerminalCheckWhichOneOnward') },
  IN: { currency: tr('layover.indianRupee'), currencyCode: 'INR', language: tr('layover.hindiEnglishOfficial'), tipping: tr('layover.tip1015RestaurantsRoundUpTaxis'), safetyTip: tr('layover.usePrePaidTaxisFromOfficialDesk') },
  AE: { currency: tr('layover.uaeDirham'), currencyCode: 'AED', language: 'Arabic / English', tipping: tr('layover.tip1015IfNoServiceCharge'), safetyTip: tr('layover.dxbHugeAllow4560MinTransit') },
  AU: { currency: tr('layover.australianDollar'), currencyCode: 'AUD', language: 'English', tipping: tr('layover.notExpectedRoundUpIfServiceGreat'), safetyTip: tr('layover.declareAllFoodItemsBiosecurityFines') },
  CA: { currency: tr('layover.canadianDollar'), currencyCode: 'CAD', language: 'English / French', tipping: tr('layover.expectedRestaurants1520'), safetyTip: tr('layover.yyzDomesticInternationalConnections') },
  BR: { currency: tr('layover.brazilianReal'), currencyCode: 'BRL', language: 'Portuguese', tipping: tr('layover.tip10ServiceChargeIncluded'), safetyTip: tr('layover.gruUseAccreditedTaxisAppsAvoidUnlicensed') },
  MX: { currency: tr('layover.mexicanPeso'), currencyCode: 'MXN', language: 'Spanish', tipping: tr('layover.tip1015Restaurants'), safetyTip: tr('layover.cdmxAirportUseOfficialAirportTaxiVouchers') },
  ZA: { currency: tr('layover.southAfricanRand'), currencyCode: 'ZAR', language: 'Zulu / Xhosa / Afrikaans / English', tipping: tr('layover.tip1015RestaurantsR520Helpers'), safetyTip: tr('layover.jnbUseOfficialTransportAwareSurroundings') },
  HK: { currency: tr('layover.hongKongDollar'), currencyCode: 'HKD', language: 'Cantonese / English', tipping: tr('layover.notExpectedSmallChangeAppreciated'), safetyTip: tr('layover.hkiaPayInLounges') },
  CN: { currency: tr('layover.chineseYuanRenminbi'), currencyCode: 'CNY', language: 'Mandarin', tipping: tr('layover.notCustomary'), safetyTip: tr('layover.pekPvgVpnMayNeededInternetAccess') },
  VN: { currency: tr('layover.vietnameseDong'), currencyCode: 'VND', language: 'Vietnamese', tipping: tr('layover.notExpectedRoundingUpAppreciated'), safetyTip: tr('layover.sgnHanUseFixedPriceTaxisFrom') },
  GR: { currency: tr('layover.euro'), currencyCode: 'EUR', language: 'Greek', tipping: tr('layover.roundUpLeave510'), safetyTip: tr('layover.athPickpocketingCanOccurTransitKeep') },
  TR: { currency: tr('layover.turkishLira'), currencyCode: 'TRY', language: 'Turkish', tipping: tr('layover.tip1015Restaurants'), safetyTip: tr('layover.istOneWorldsBusiestFollowSignsEarly') },
  PH: { currency: tr('layover.philippinePeso'), currencyCode: 'PHP', language: 'Filipino / English', tipping: tr('layover.tip10IfNoServiceCharge'), safetyTip: tr('layover.mnlKeepReceiptsAllPurchasesNeededSecurity') },
};

interface Props {
  countryCode: string | null;
  countryName?: string;
}

export function AirportEssentialsCard({ countryCode, countryName }: Props) {
  const code = countryCode?.toUpperCase() ?? '';
  const data = ESSENTIALS[code];
  if (!data) return null;

  return (
    <View style={styles.card}>
      <Text style={styles.heading}>{tr('layover.airportEssentials')}</Text>
      {countryName ? <Text style={styles.subhead}>{countryAsShown(countryName)}</Text> : null}

      <View style={styles.grid}>
        <Row icon={<Banknote size={14} color={color.deep} />} label={tr('layover.currency')} value={`${data.currency} (${data.currencyCode})`} />
        <Row icon={<Languages size={14} color={color.deep} />} label={tr('layover.language')} value={languagesAsShown(data.language)} />
        <Row icon={<Info size={14} color={color.deep} />} label={tr('layover.tipping')} value={data.tipping} />
      </View>

      <View style={styles.safetyRow}>
        <ShieldCheck size={13} color={color.success} />
        <Text style={styles.safetyText}>{data.safetyTip}</Text>
      </View>
    </View>
  );
}

function Row({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowIcon}>{icon}</View>
      <View style={styles.rowBody}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowValue}>{value}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.sm,
  },
  heading: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  subhead: {
    ...t.small,
    color: color.mute,
    marginTop: -space.xs,
  },
  grid: {
    gap: space.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
  },
  rowIcon: {
    width: 22,
    alignItems: 'center',
    marginTop: 1,
  },
  rowBody: {
    flex: 1,
    gap: 1,
  },
  rowLabel: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  rowValue: {
    ...t.small,
    color: color.ink,
    lineHeight: 17,
  },
  safetyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.xs,
    backgroundColor: 'rgba(52,168,83,0.07)',
    borderRadius: radius.sm,
    padding: space.sm,
    marginTop: space.xs,
  },
  safetyText: {
    ...t.small,
    color: color.ink,
    flex: 1,
    lineHeight: 17,
  },
});

/** "English / Malay" in the reader's language. The table names a language the way profiles store it. */
function languagesAsShown(names: string): string {
  return names.split(' / ').map((name) => codeText(name)).join(' / ');
}
