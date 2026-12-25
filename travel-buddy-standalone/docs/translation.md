# Translating the app

The app comes in English (the source), Vietnamese, Arabic, Korean, Simplified Chinese, Spanish, Brazilian Portuguese,
French, Japanese and Thai. Its own words live in language files; nothing a person reads is written into the code.

| What | Where |
|---|---|
| The languages: name, direction, whether a native speaker has checked them | `src/i18n/locales.ts` |
| The words | `src/i18n/catalogs/<language>/<area>.ts` |
| Reading them: `tr`, `isRTL`, dates, numbers, money | `src/i18n/index.ts` |
| `trx`, for elements inside a sentence (needs React) | `src/i18n/rich.ts` |
| Which language a run is in | `src/i18n/boot.ts`, decided in `startPlan.ts` |
| What goes along when the app restarts itself | `src/i18n/ownRestart.ts` |
| Choosing it | `app/settings/language.tsx`, carried out by `changeLanguage.ts` |
| Permission questions of iOS | `locales/<language>.json`, named in `app.json` |
| The web pages of the app's own server | `server/words.js` |
| The upload notice of Android | `UploadWords.kt` in `modules/portava-background-upload` |
| What the server writes: notifications, errors | `artifacts/api-server/src/i18n/`, built the same way |

## Add a text

1. Put it into the English file of its area, with a key that says what it is: `deleteTitle: 'Delete this trip?'`.
2. Put a text of every other language under the same key. A missing one shows English and fails the check below.
3. Use it: `tr('trips.deleteTitle')`. A key that does not exist is a compile error.

Write whole sentences. A sentence that is put together from pieces cannot be translated, because the pieces stand in
another order elsewhere.

- **A value in a sentence:** `invited: '{name} invited you'` and `tr('trips.invited', { name })`. Translations may
  move `{name}`, never rename it.
- **A number of things:** `photos: { one: '{count} photo', other: '{count} photos' }` and
  `tr('trips.photos', { count })`. Vietnamese, Korean, Chinese, Japanese and Thai need only `other`; Spanish, Portuguese and
  French `one` and `other`; Arabic `zero`, `one`, `two`, `few`, `many` and `other`. Portuguese and French use `one` for 0 as
  well, so `{count}` stays in both forms. Never add an "s" in the code.
- **A link or bold words inside a sentence:** `trx('auth.agree', { terms: <Text onPress={open}>{tr('auth.terms')}</Text> })`.
- **Dates, times, numbers, prices, lists:** `formatDate`, `formatTime`, `formatNumber`, `formatMoney`, `formatList`.
  They follow the phone's region and its 12/24-hour setting.
- **Finished sentences that the code puts one behind the other:** `joinSentences(first, second)`, and `withStop(text)` for
  one that may lack its full stop. Chinese and Japanese write "。" and no space, Thai a space and no full stop, French a space
  in front of ":", so never write `' '`, `'. '`, `': '` or `', '` between two texts; `src/i18n/sentences.ts` also has
  `labelled(name, value)`, `inBrackets(remark)`, `titleThen(title, text)`, `listComma()` and `listSemicolon()`.
- **French** drops the vowel of "de", "que" and "le" in front of another one, and nobody knows the first letter of a value:
  the sentence puts another word before it, "le voyage « {title} »".
- **A person whose name is not known:** a text of its own ("Someone invited you"), not a word in the place of `{name}`:
  Korean puts an ending behind every name. Where our word ("this traveler") does stand there, `src/i18n/honorific.ts`
  leaves out the 님 or さん behind it.
- **Values that are stored or sent** (interests, reasons, statuses): store and compare the value, show its words. For
  a list that the code knows, give each value a key, as `OPTION_LABELS` in `app/settings/index.tsx` does. For values
  that the server may add to, use `codeText(value)` or `codeLabel(value)`, and put the words into the `codes` file.
  Countries are stored by their English names and shown with `countryName(value)`.
- **Something that failed:** `errorCopy(error, tr('trips.couldNotSave'))`, with the `Error` itself and never its
  `message`. The server's reason is shown when it is written for people, else your sentence, and without a connection
  your sentence with "check your connection". What the phone or a library says is English and never reaches a reader of
  another language. Do not look for words in the result to find out what happened: ask for the `reason` or the kind of
  the error.
- **A text that leaves the screen** (copied, sent, used as a file name): `withoutMarks(text)`. In Arabic `tr` puts
  invisible marks around each value, so that a Latin name does not mix up the sentence.
- **A notification for later:** the phone keeps its words, also when the app has started again in another language.
  Give it a name, store what its words are made of, and make them again at the start, as `src/lib/ownAlerts.ts` does.

`tr()` is a plain function and also works in services and in tables outside of components, because a run of the app has
one language.

Styles need no care for the letters of a language: `typography.ts` adjusts letter spacing, line height and fonts of
every `StyleSheet.create`.

They need room for longer words: Spanish, Portuguese and French labels are up to 40 % longer than English ones, and
Japanese and Thai lines are higher. A text beside an icon, a switch or another text in a row has `flexShrink: 1` (on a phone a
text does not give way by itself and pushes its neighbours out), so has a `View` around such texts; a button of a set width has
padding at its sides and `textAlign: 'center'`; `numberOfLines={1}` is for names, not for words of ours; and nothing that holds
a text has a fixed height. Look at a new screen in French at 375 points.

## Texts that people type

- **A value the server compares** (a city, a country, a language, the kind of a Buddy) goes out by its stored name:
  `src/lib/typedNames.ts` turns "Đà Nẵng", "دا نانغ", "다낭시", "ダナン" and "ดานัง" into "Da Nang", also without accents and with
  an article ("la Hollande"). Everyday names are in `everydayNames.ts`. `otherNamesOf()` has them for searching in a list.
  Names that a phone gives for a position are treated the same way.
- **A list typed into one field:** `splitTyped()` in `src/lib/typedList.ts` knows the comma of every keyboard, the space that
  Thai writes instead, and "y", "et", と between two things it is told to know.
- **Searching in a list the phone has already:** `foundIn(typed, name, …)`, so that "jose" finds José.
- **Numbers:** `parseTypedNumber` and its neighbours read every keyboard's digits and signs.
- **Search words** ("tonight", "food"): `src/lib/intentWords.ts`, `intentWordsRomance.ts` for Spanish, Portuguese and French,
  and `intentWordsEastAsia.ts` and `intentWordsJapaneseThai.ts`, where a word is found anywhere in the text. Each of them says
  what tells a word from the longer ones it is a piece of. A false hit is worse than a miss.
- **Korean, Chinese and Japanese** put a whole syllable or word into one sign, and names have no spaces and begin with the
  family. So a field that waits for three letters counts them with `lettersTyped()`, and nobody's first word is taken for the
  first name. A sentence may have no space at all.
- **The letters for a missing picture** come from `nameWords()` and `letterOf()` (`src/lib/signNames.ts`), never from the first
  character of each word: "João da Silva" is JS, 김민준 is 김, and a Thai name can begin with a vowel that belongs to the next letter.
- **Keys in a browser:** while a word is put together from several keys, Enter and the arrows belong to the keyboard's own
  list. `onSubmitEditing` knows that; code that listens to keys itself checks `isComposing`, as `SmartInput.tsx` does.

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

`zh` is Simplified Chinese: `zh`, `zh-CN`, `zh-SG` and everything with `Hans` match it. Traditional Chinese (`Hant`, or
Taiwan, Hong Kong and Macau without a script) is another written language, which the app does not have. Such a phone gets the
next language of its list, else English, and its owner can still choose 简体中文 in Settings. A browser puts a bare `zh` behind
`zh-TW` by itself; that one does not count either. The rule is `localeOf()` in `src/i18n/locales.ts`. `server/words.js`,
`UploadWords.kt` and the API server have it once more, each in its own language, with tests of their own.

Spanish, Portuguese and French are matched whatever their region: a phone in es-MX or fr-CA keeps its own way to write dates and
prices, and pt-PT gets the Portuguese of Brazil, which is the only one. Thai dates have the year that tickets have, 2026 and not
2569, also on an iPhone, which goes by the calendar of the country (`format.ts`).

Another language needs a restart, because the phone reads the direction of the layout only while it starts the app. The
app restarts itself once at most: the attempt is remembered, and a run in the background is never restarted. In a
browser the page is loaded again.

A restart ends everything that lives only in memory. `ownRestart.ts` knows who has something there, and each of them
registers itself with `onOwnRestart()`:

- **`handOver`**, for what can go along. A login without "Remember me" is the case today: `src/lib/loginHandOver.ts`
  writes it down right before the restart, in the phone's secure storage or, in a browser, in the memory of that one
  tab. The next start deletes it before using it, and uses it only in the run that this restart began and within half a
  minute. When it cannot be written, the language screen says that the person has to sign in again, and asks.
- **`busy`**, for what cannot: a password reset, a call, a voice message that is not sent yet. The language screen says
  that unsent things are lost. The app itself, which restarts unasked when Android's language was changed, then does not
  restart: that run stays in its language and the next start is right.

The phone hands a restarted app the link and the push tap that once opened it, as if they were new. `firstOpened()` and
`lastOpenedTap()` tell that they are not. Whoever reads the launch link or the last tap has to ask them.

Every request to our API that goes through `fetch` carries the language (`Accept-Language`, added in `apiLanguage.ts`).
A request that does not, such as an XMLHttpRequest, a stream of `expo/fetch` or a native upload, adds it itself with
`withApiLanguage()` or `appLocale()`; without it the server answers in English. Images, videos and downloads go without.

After sign-in the language is also stored in the profile (`src/services/appLanguageProfile.ts`), for notifications and
e-mails to that person. Every start compares, so they come in the language of the device that was started last. Our API
tells it to nobody else. Reading the table directly is closed by migration 4399, which therefore has to be on a database
before an app that stores the language is released for it.

The permission questions of iOS are asked by the phone: they follow the language that the phone has for the app, not a
choice made in the app.

Do not set `supportsRTL` or `forcesRTL` of the `expo-localization` plugin: on iOS they undo the direction at every
start.

## Add a language

The compiler and the tests name most of what is missing.

1. `src/i18n/locales.ts`: its code, its own name, direction, regional format, and `review: 'machine'`. When it is written in
   more than one way, `localeOf()` says which tags mean it.
2. `src/i18n/plural.ts`: its plural rule. The forms also go into `PLURAL_FORMS` in `scripts/check-translations.mjs`.
3. `src/i18n/catalogs/<code>/`: every file of the English folder; then its line in `src/i18n/loadCatalog.ts` and in
   `src/i18n/testing/speaking.ts`. `countries.ts` can be made with `Intl.DisplayNames` (short names).
4. The few words and rules in code: the first weekday, the words of a list and the way of writing large numbers in
   `format.ts`, line height in `typography.ts`, the letters no sentence of the language is without, "Please try again." and
   "check your connection" in `errorText.ts`. A language with the letters of English is told from it by its small words, in
   `errorWords.ts`. The full stop and the commas in `sentences.ts` when it has its own.
5. What people type: `everydayNames.ts`, `typedList.ts` and the words behind `intentWords.ts`, see above.
6. `server/words.js` and `UploadWords.kt`, with their tests.
7. `locales/<name>.json`: the permission questions. In `app.json` add it to `locales` and to both lists of
   `supportedLocales` of `expo-localization`. The names are those of the platforms, and
   `src/lib/__tests__/appConfigLanguages.test.ts` holds them to it: an iPhone wants `zh-Hans`. Android's list goes into two
   files that spell a region differently, and `zh-CN` breaks the build, so it has the language alone;
   `plugins/withAndroidChineseResources.js` keeps the words of the libraries that lie in `values-zh-rCN`. Portuguese is `pt-BR`
   for an iPhone and `pt` for Android, whose libraries keep the Brazilian words in `values-pt`. All of this reaches phones only
   with a new build.
8. `artifacts/api-server/src/i18n/`: the code in `locale.ts` and its catalogs.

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

## Going live, in this order

1. Migration 4399 on the database. Without it the language of a person can be read from the table with the public key.
2. The server. It answers in another language only to an app that asks for it; the installed versions keep getting English.
   The new app also understands an older server, but then answers and refusals from there are in English.
3. A new build of the app for both stores. An update over the air is not enough: `expo-localization`, the permission
   questions in `locales/` and the words of the Android upload notice are native parts.

Names that the app gives to something without one ("Dropped pin", "Saved place") are saved in English and said in the
reader's language by `shownName()` (`src/lib/location/shownPlace.ts`); the same for words inside a message with
`ownWords()` and `sentLine()` (`src/features/telegraph/kinds/ownWords.ts`). Add new ones there.
