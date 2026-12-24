/**
 * Finds English words written straight into app code instead of coming from tr().
 *
 * It reads the syntax tree only, so it judges by PLACE (a <Text>, a `title=`, an Alert) and, where the place
 * says nothing, by LOOKS (a capital letter and a space). It cannot know that a string is an identifier that
 * happens to look like a sentence; `// i18n-ignore: <reason>` on the line, or the line above, says so.
 */
import ts from 'typescript';

/** Props and object fields whose value is shown or read aloud. */
export const TEXT_NAMES = new Set(`accessibilityHint accessibilityLabel accessibilityRoleDescription accessibilityValueText actionLabel advice alt
  authorizeMessage backLabel blockLabel blurb body bodyText button buttonLabel buttonText buttonTitle cancelLabel cancelText cancelButtonTitle caption
  closeAccessibilityLabel closeLabel closedLabel confirmBody confirmLabel confirmText confirmTitle copy cta ctaLabel dateSub desc description detail
  details disclaimer doneLabel empty emptyBody emptyHint emptyLabel emptyMessage emptyState emptySub emptySubtitle emptyText emptyTitle errorLabel
  errorMessage errorText errorTitle explanation failureMessage fallbackLabel footer footnote footnoteText header headerTitle heading headline helper
  helperText hint infoText initialLabel instruction instructions intro kicker label labelText leftLabel loadingLabel loadingMessage loadingText
  lockedLabel longLabel memberLabel message metaLabel msg note notice noticeText overline placeholder primaryLabel problem prompt promptMessage
  question reasonLabel retryLabel rightLabel secondaryLabel sectionTitle sentence sheetSubtitle sheetTitle shortLabel statusLabel statusText sub
  subLabel sublabel submitLabel subText subtext subtitle successMessage summary tabBarLabel tabLabel tagline teachConfirmation text tip title
  toast toastMessage tooltip triggerLabel unavailableText unit unitLabel unknownLabel warning warningText why zeroState`.split(/\s+/));

/** Props and fields that never hold a text, whatever it looks like. */
const NOT_TEXT_NAMES = new Set(`Authorization accessibilityRole animationType apiKey autoCapitalize autoComplete channelId city cityName code color contentType
  country countryName dataKey display endpoint event eventName eventType fallback family field flag font fontFamily fontWeight format headers href icon iconName id
  identifier intent key kind keyboardType language lang locale method mode model name nativeID nearCity neighborhood operation origin originalText pathname pattern
  pointerEvents provider reasonCode region resizeMode returnKeyType role route scope screen selectionColor source style surface tag testID textContentType
  timeZone tintColor to type uri url value variant verbatim`.split(/\s+/));

/** Calls whose string arguments people read. Checked by the last name: Alert.alert and showAlert(). */
const TEXT_CALLS = /^(alert|showAlert|webAlert|confirm|prompt|toast|showToast|notify|flash|announce|announceForAccessibility(WithOptions)?|show|showError|showNotice|showMessage|fail|setError|set\w*(Error|Err|Message|Msg|Notice|Status|StatusText|Hint|Banner|Toast|Warning|Feedback|Note|Info|Problem|Failure)|set(Status|Label|Title|Subtitle|Caption))$/;
/** Calls whose string arguments nobody reads. */
const SILENT_CALLS = /^(setRequestHeader|log|warn|error|info|debug|trace|require|captureException|captureMessage|addBreadcrumb|reportCrash|logServiceError|track\w*|emit\w*|record\w*|from|select|eq|in|or|order|rpc|channel|on|invoke|getItem|setItem|removeItem|startsWith|endsWith|includes|indexOf|split|join|replace|replaceAll|match|test|has|get|set|add|delete|createElement|describe|it|setOptions\w*|navigate|requireNativeModule|querySelector|setAttribute|setProperty|append|postMessage|RegExp)$/;

const LETTERS = /\p{L}{2,}/u;
const IDENTIFIER = /^[A-Z][a-z]+(?:[A-Z][a-z]+)+$|^[\p{Ll}\d]+(?:[-_./:#][\p{L}\d]+)*$|^[a-z]+(?:[A-Z][a-z\d]*)+$|^[A-Z\d]+(?:_[A-Z\d]+)+$/u;
// "API 500" and "HTTP 404" are markers other code recognises, not messages.
const MACHINE = /^((API|HTTP)( (\{\}|X\b|\d)|$)|Bearer |WEBVTT|[?&]\w+=|https?:|wss?:|mailto:|tel:|data:|file:|geo:|[a-z][\w+.-]*:\/\/|#[\da-fA-F]{3,8}$|&[a-z]+=|rgba?\(|\/|\.\/|@)|^[\w-]+\/[\w.+*-]+$|^(YYYY|yyyy|HH|hh|MM|DD)\b|^[A-Z][a-z]+_\d{3}\w*$|\b[A-Z\d]+(_[A-Z\d]+){2,}\b/;

export const hasWords = (text) => LETTERS.test(text);
/** A word or sentence a person could read, for places that are known to be read. */
const isWording = (text) => hasWords(text) && !MACHINE.test(text.trim());
/** Looks like a sentence on its own: for places that do not say what the string is for. */
const looksLikeSentence = (text) => isWording(text) && /^\s*[“"‘'(]?\p{Lu}[^\s]*\s+\S/u.test(text) && !/^[A-Z\d_]+(\s*,\s*[A-Z\d_]+)*$/.test(text.trim());

/** The text a JSX child really shows: lines trimmed and joined the way the JSX compiler does it. */
export function jsxTextValue(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept = lines.map((line, i) => {
    let text = line.replace(/\t/g, ' ');
    if (i !== 0) text = text.replace(/^ +/, '');
    if (i !== lines.length - 1) text = text.replace(/ +$/, '');
    return text;
  }).filter(Boolean);
  return decodeEntities(kept.join(' '));
}
const ENTITIES = { apos: "'", quot: '"', amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–', middot: '·', bull: '•', times: '×', rarr: '→', larr: '←', copy: '©', deg: '°', eacute: 'é' };
const decodeEntities = (text) => text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, dec, hex, name) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? whole);

/** The text of a string literal. In JSX, title="A &amp; B" is written like HTML and shows "A & B". */
export const literalText = (node) => (ts.isJsxAttribute(node.parent) ? decodeEntities(node.text) : node.text);

/** The words in a string expression: 'a', `a ${x} b`, 'a ' + x. Null when it is not one. Values become `{}`. */
export function stringPattern(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return literalText(node);
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('');
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = stringPattern(skipWrappers(node.left));
    const right = stringPattern(skipWrappers(node.right));
    return left === null && right === null ? null : `${left ?? '{}'}${right ?? '{}'}`;
  }
  return null;
}
export function skipWrappers(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
  return node;
}

const PLACE_NAMES = /^(city|cityName|nearCity|country|countryName|neighborhood|region)$/;
const nameOf = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name) ? name.text : null);
export const calleeName = (call) => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : null);
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const CHOICE = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken]);

function enclosingFunctionName(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isFunctionLike(at)) continue;
    if (at.name) return nameOf(at.name) ?? '';
    const holder = at.parent;
    if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name.text;
    if (ts.isPropertyAssignment(holder)) return nameOf(holder.name) ?? '';
    return '';
  }
  return '';
}
const TEXT_FUNCTION = /(label|text|title|copy|message|describe|description|caption|hint|subtitle|summary|headline|sentence|wording|phrase|reason|explain|status)/i;

const isSum = (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
function wholeSum(node) {
  while (isSum(node.parent) || (ts.isParenthesizedExpression(node.parent) && isSum(node.parent.parent))) node = node.parent;
  return node;
}

/**
 * Where a string expression ends up. 'shown': people read it. 'maybe': only its looks say so. null: not a text.
 * `why` names the place, for the report.
 */
export function placeOf(expression) {
  let node = expression;
  let parent = node.parent;
  for (;;) {
    const through = ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent)
      || (ts.isConditionalExpression(parent) && parent.condition !== node)
      || (ts.isBinaryExpression(parent) && CHOICE.has(parent.operatorToken.kind) && !(parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.left === node));
    if (!through) break;
    node = parent;
    parent = node.parent;
  }
  // "Da Nang, Vietnam" as the stored name of a place.
  if (ts.isPropertyAssignment(parent) && nameOf(parent.name) === 'displayName' && /^\p{Lu}[\p{L} .'’-]+, \p{Lu}[\p{L} ]+$/u.test(stringPattern(expression) ?? '')) return null;
  if (ts.isPropertyAssignment(parent) && PLACE_NAMES.test(nameOf(parent.name) ?? '')) return /\s\p{Ll}{2,}\s\p{Ll}/u.test(stringPattern(expression) ?? '') ? { certainty: 'maybe', why: `${nameOf(parent.name)}:` } : null;
  const byLooks = (why) => ({ certainty: 'maybe', why });
  const shown = (why) => ({ certainty: 'shown', why });
  const named = (name, why) => (name === null ? byLooks(why) : TEXT_NAMES.has(name) ? shown(why) : NOT_TEXT_NAMES.has(name) ? null : byLooks(why));

  const inSum = isSum(parent);
  if (ts.isTemplateSpan(parent) || inSum) {
    // `/trips/${id ?? 'new'}`: a word is a text only inside a text. `${city} · ${mood ?? 'Quiet'}` has no words of
    // its own, so there the place decides, or the looks of the word.
    const outer = inSum ? wholeSum(parent) : parent.parent;
    const place = placeOf(outer);
    const pattern = stringPattern(outer) ?? '{}{}';
    if (!place || MACHINE.test(pattern) || /\/\{\}|\{\}\/|=\{\}|\{\}[:_#-]|[:_#-]\{\}/.test(pattern.replace(/: \{\}/g, ''))) return null;
    if (isTextIn(place, pattern) || (place.certainty === 'shown' && !hasWords(pattern.replace(/\{\}/g, ' ')))) return shown('inside a text');
    return /\s/.test(pattern.trim()) || !hasWords(pattern.replace(/\{\}/g, ' ')) ? { certainty: 'piece', why: 'inside what may be a text' } : null;
  }
  if (ts.isJsxExpression(parent)) {
    if (ts.isJsxAttribute(parent.parent)) return named(nameOf(parent.parent.name), `${parent.parent.name.getText()}=`);
    return shown('on the screen');
  }
  if (ts.isJsxAttribute(parent)) return named(nameOf(parent.name), `${parent.name.getText()}=`);
  if (ts.isPropertyAssignment(parent)) return parent.name === node ? null : named(nameOf(parent.name), `${parent.name.getText()}:`);
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    if (parent.expression === node) return null;
    const name = calleeName(parent) ?? '';
    if (/Error$/.test(name) && !/^set/.test(name) && ts.isNewExpression(parent)) return { certainty: 'maybe', why: 'thrown' };
    if (TEXT_CALLS.test(name) && !/^console$/.test(parent.expression.expression?.getText?.() ?? '')) return byName(name, expression);
    return SILENT_CALLS.test(name) ? null : byLooks(`${name}()`);
  }
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === node)) {
    const name = ts.isArrowFunction(parent) && ts.isVariableDeclaration(parent.parent) && ts.isIdentifier(parent.parent.name) ? parent.parent.name.text : enclosingFunctionName(node);
    return TEXT_FUNCTION.test(name) ? capitalised(expression, `returned by ${name}`) : byLooks('returned');
  }
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isPropertyDeclaration(parent)) {
    const name = nameOf(parent.name);
    return name !== null && TEXT_NAMES.has(name) ? shown(`${name} =`) : byLooks(`${name ?? 'value'} =`);
  }
  if (ts.isBinaryExpression(parent)) {
    if (EQUALITY.has(parent.operatorToken.kind)) return null;
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? byLooks('assigned') : null;
  }
  if (ts.isArrayLiteralExpression(parent)) return byLooks('in a list');
  return null;
}
/** Whether a string at this place is something a person reads. A single capitalised word at a place that says nothing is only 'word'. */
function isTextIn(place, pattern) {
  if (place.certainty === 'piece') return isWording(pattern) && /\p{Ll}+\s+\S|\s\p{Ll}{2,}/u.test(pattern);
  const alone = pattern.replace(/\{\}/g, ' ');
  if (place.certainty !== 'shown') return looksLikeSentence(pattern.replace(/\{\}/g, 'X'));
  if (!isWording(alone)) return false;
  return !IDENTIFIER.test(pattern) || place.why === 'on the screen' || place.why === 'inside a text' || /^accessibility|^placeholder/.test(place.why);
}
const CODE_WORDS = new Set('Enter Escape Tab Backspace Delete Space Shift Control Error Object String Number Boolean Array Date Promise Map Set Symbol Infinity Expo Android Platform Bearer Georgia Courier Menlo Helvetica Roboto System Accept Gregorian Unauthorized Forbidden'.split(' '));
const isLoneWord = (text) => /^\p{Lu}\p{Ll}{2,}$/u.test(text) && !CODE_WORDS.has(text);

/** setStatus('loading') is a state, setStatus('Saved') a text. */
const byName = (name, expression) => capitalised(expression, `${name}()`);
function capitalised(expression, why) {
  const text = stringPattern(expression) ?? '';
  return { certainty: /^\W*\p{Lu}/u.test(text) || /\s/.test(text.trim()) ? 'shown' : 'maybe', why };
}

const isJsxParent = (node) => ts.isJsxElement(node) || ts.isJsxFragment(node);
const insideTypeOrImport = (node) => ts.isLiteralTypeNode(node.parent) || ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)
  || ts.isExternalModuleReference(node.parent) || ts.isTemplateLiteralTypeSpan?.(node.parent);

/** `status.replace(/_/g, ' ')`: English by accident, because the code is. */
function showsCodeAsWords(node) {
  if (!ts.isCallExpression(node) || !/^replace(All)?$/.test(calleeName(node) ?? '') || node.arguments.length !== 2) return false;
  const [from, to] = node.arguments;
  return ts.isStringLiteralLike(to) && to.text === ' ' && (ts.isRegularExpressionLiteral(from) ? /^\/(_\+?|\[[-_\s\\]+\]\+?)\/g?$/.test(from.text) : ts.isStringLiteralLike(from) && from.text === '_');
}

/** Lines that carry `i18n-ignore: reason`, on the line itself or the line above. */
export function ignoredLines(sourceText) {
  const lines = new Set();
  sourceText.split('\n').forEach((line, i) => {
    if (/i18n-ignore:\s*\S/.test(line)) { lines.add(i); if (/^\s*(\/\/|\/\*|\{\s*\/\*|\*)/.test(line)) lines.add(i + 1); }
  });
  return lines;
}

/** Every English text written straight into one file: { node, text, certainty, why, line }. */
export function findAppTexts(sourceFile) {
  const ignored = ignoredLines(sourceFile.text);
  const found = [];
  const lineOf = (node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
  const add = (node, text, place) => { if (!ignored.has(lineOf(node))) found.push({ node, text, ...place, line: lineOf(node) + 1 }); };
  const visit = (node) => {
    if (ts.isJsxText(node)) {
      const text = jsxTextValue(node.text);
      if (hasWords(text) && isJsxParent(node.parent)) {
        const start = node.getStart(sourceFile) + (node.text.length - node.text.trimStart().length);
        const line = sourceFile.getLineAndCharacterOfPosition(start).line;
        if (!ignored.has(line)) found.push({ node, text, certainty: 'shown', why: 'on the screen', line: line + 1 });
      }
      return;
    }
    if (showsCodeAsWords(node)) add(node, node.getText(sourceFile), { certainty: 'shown', why: 'a code shown as words, use codeText()' });
    const pattern = stringPattern(node);
    if (pattern !== null && !insideTypeOrImport(node)) {
      const place = placeOf(node);
      if (place) {
        if (isTextIn(place, pattern)) add(node, pattern, place);
        else if (place.certainty === 'maybe' ? isLoneWord(pattern) : place.certainty === 'piece' && /^\p{L}{3,}$/u.test(pattern)) add(node, pattern, { certainty: 'word', why: `one word, ${place.why}` });
      }
      // Values inside a template or a sum can hold texts of their own.
      if (ts.isTemplateExpression(node)) node.templateSpans.forEach((span) => visit(span.expression));
      else if (ts.isBinaryExpression(node)) visitSum(node);
      return;
    }
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    ts.forEachChild(node, visit);
  };
  const visitSum = (node) => {
    for (const side of [node.left, node.right]) {
      const inner = skipWrappers(side);
      if (ts.isBinaryExpression(inner) && stringPattern(inner) !== null) visitSum(inner);
      else if (stringPattern(inner) === null) visit(side);
      else if (ts.isTemplateExpression(inner)) inner.templateSpans.forEach((span) => visit(span.expression));
    }
  };
  visit(sourceFile);
  return found;
}
