# Translating the app

The app comes in English (the source), Vietnamese and Arabic. Its own words live in language files; nothing a person
reads is written into the code.

| What | Where |
|---|---|
| The languages: name, direction, whether a native speaker has checked them | `src/i18n/locales.ts` |
| The words | `src/i18n/catalogs/<language>/<area>.ts` |
| Reading them: `tr`, `isRTL`, dates, numbers, money | `src/i18n/index.ts` |
| `trx`, for elements inside a sentence (needs React) | `src/i18n/rich.ts` |
| Which language a run is in | `src/i18n/boot.ts`, decided in `startPlan.ts` |
| Choosing it | `app/settings/language.tsx`, carried out by `changeLanguage.ts` |
| Permission questions of iOS | `locales/<language>.json`, named in `app.json` |
| What the server writes: notifications, errors | `artifacts/api-server/src/i18n/`, built the same way |

## Add a text

1. Put it into the English file of its area, with a key that says what it is: `deleteTitle: 'Delete this trip?'`.
2. Put a Vietnamese and an Arabic text under the same key. A missing one shows English and fails the check below.
3. Use it: `tr('trips.deleteTitle')`. A key that does not exist is a compile error.

Write whole sentences. A sentence that is put together from pieces cannot be translated, because the pieces stand in
another order elsewhere.

- **A value in a sentence:** `invited: '{name} invited you'` and `tr('trips.invited', { name })`. Translations may
  move `{name}`, never rename it.
- **A number of things:** `photos: { one: '{count} photo', other: '{count} photos' }` and
  `tr('trips.photos', { count })`. Vietnamese needs only `other`; Arabic needs `zero`, `one`, `two`, `few`, `many` and
  `other`. Never add an "s" in the code.
- **A link or bold words inside a sentence:** `trx('auth.agree', { terms: <Text onPress={open}>{tr('auth.terms')}</Text> })`.
- **Dates, times, numbers, prices, lists:** `formatDate`, `formatTime`, `formatNumber`, `formatMoney`, `formatList`.
  They follow the phone's region and its 12/24-hour setting.
- **Values that are stored or sent** (interests, reasons, statuses): store and compare the value, show its words. For
  a list that the code knows, give each value a key, as `OPTION_LABELS` in `app/settings/index.tsx` does. For values
  that the server may add to, use `codeText(value)` or `codeLabel(value)`, and put the words into the `codes` file.
  Countries are stored by their English names and shown with `countryName(value)`.
- **A text that leaves the screen** (copied, sent, used as a file name): `withoutMarks(text)`. In Arabic `tr` puts
  invisible marks around each value, so that a Latin name does not mix up the sentence.

`tr()` is a plain function and also works in services and in tables outside of components, because a run of the app has
one language.

Styles need no care for the letters of a language: `typography.ts` adjusts letter spacing, line height and fonts of
every `StyleSheet.create`.

## Screens that run from right to left

In Arabic the whole screen mirrors. It can only do so when nothing says "left" and means "where reading starts":

- **Styles:** `marginStart`, `paddingEnd`, `start: 8`, `borderTopEndRadius`. Equal pairs such as `left: 0, right: 0`
  may stay.
- **Icons with a direction** (back, next, send, open, log out) come from `src/components/icons/directional.tsx`. An arrow
  in a text: `forwardArrow()`, or `inOrder(from, to)` between two names.
- **What must not mirror** (something placed on a photo, a map, the timeline of a video): `ltrBox()` on its box, and
  `left` and `right` inside. `readingBox()` turns a caption in it back.
- **Fingers and scroll positions** never mirror by themselves. Multiply a sideways distance by `readingSign()` and read
  the position of a list with `scrolledFromStart()`.
- **Phone numbers, codes, addresses, @handles, coordinates, "+3":** `ltrText(value)`; the field to type them in:
  `ltrInput()`. A time range such as 18:05 – 19:30 needs nothing.

`src/i18n/direction.ts` says why for each helper. `textAlign: 'left'` and `'right'` mean start and end on a phone. Two
things make up for differences between platforms: `readingAlignment.ts` lines up texts on an iPhone whose own language
is another one, and in a browser the `react-native-web-*` files of `src/shims/` (named in `metro.config.js`) let texts,
fields, icons and sideways lists behave as on a phone.

## What is never translated

Portava, names of people, places and companies, addresses, @handles, #hashtags, codes and currency codes; what people
write themselves; values that are stored or sent; words for developers (logs, crash reports) and for staff (the admin
screens). In the list of the app's languages each one has its own name: "Tiếng Việt", not "Vietnamese".

What people post is translated by another part of the app, for whoever asks for it: Settings → Content Language
(`preferred_language` in the profile). It has nothing to do with the language of the app (`default_language`).

## Which language a run is in

The choice in Settings, else the first language on the phone's own list that the app comes in, else English. `index.ts`
runs `boot.ts` before any other module, so that every text is right from the first one on. Keep that order.

Another language needs a restart, because the phone reads the direction of the layout only while it starts the app. The
app restarts itself once at most: the attempt is remembered, and a run in the background is never restarted. In a
browser the page is loaded again.

Every request to our API carries the language (`Accept-Language`, added around `fetch` in `apiLanguage.ts`). After
sign-in it is also stored in the profile (`src/services/appLanguageProfile.ts`), for notifications and e-mails to that
person. The server tells it to nobody else.

Do not set `supportsRTL` or `forcesRTL` of the `expo-localization` plugin: on iOS they undo the direction at every
start.

## Add a language

The compiler and the tests name most of what is missing.

1. `src/i18n/locales.ts`: its code, its own name, direction, regional format, and `review: 'machine'`.
2. `src/i18n/plural.ts`: its plural rule. The forms also go into `PLURAL_FORMS` in `scripts/check-translations.mjs`.
3. `src/i18n/catalogs/<code>/`: every file of the English folder; then its line in `src/i18n/loadCatalog.ts`.
4. `locales/<code>.json`: the permission questions. In `app.json` add it to `locales` and to `supportedLocales` of
   `expo-localization`. Both reach phones only with a new build.
5. `artifacts/api-server/src/i18n/`: the code in `locale.ts` and its catalogs.

## When a native speaker has checked a language

Set `review` in `src/i18n/locales.ts` from `'machine'` to `'checked'`, in the same change as the corrections. The note
"Translated by a machine" then disappears from the language screen. It speaks for every text of the language, the
permission questions and the server's texts included. When machine-made texts join a checked language later, set it back
until somebody has read them.

## Checks

- `pnpm check:translations` fails on an English text in the code, a missing or empty translation, other placeholders, a
  missing plural form and an unused text. `node scripts/check-translations.mjs --list app/settings` names what is still
  written into the code below a path.
- `pnpm check:rtl-layout` fails on a style, an icon or a scroll position that would not mirror. Where left really is the
  left, write `// rtl-ok: why` beside it.
- Tests compare English texts. `src/i18n/testing/` helps with the rest: `inLanguage.ts` draws a screen in another
  language and names the English that is left on it, `sourceInEnglish.ts` puts the English words back for tests that
  read source code, and `fakePhone.ts` is a phone with languages, a clock and layout switches.
