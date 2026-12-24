import { providerModel } from "./providerVersions.js";
/**
 * Translation provider abstraction.
 *
 * Interface + MockTranslationProvider (dev/test) + OpenAITranslationProvider.
 * Provider selection via env vars:
 *   TRANSLATION_PROVIDER        — 'self-hosted' (default) | 'openai' (explicit legacy opt-in) | 'mock' (test only)
 *   TRANSLATION_ENABLED         — 'true' | 'false' (default 'true')
 *   TRANSLATION_TIMEOUT_MS      — number (default 8000)
 *
 * NEVER log full message body. Only log message_id, status, source/target, provider, error code.
 */

import { getOpenAI } from './openai';
import { SelfHostedTranslationProvider } from './selfHostedTranslation.js';

// ── Shapes ────────────────────────────────────────────────────────────────────

export interface DetectLanguageResult {
  language: string;   // ISO 639-1, e.g. 'en'
  confidence: 'high' | 'low';
}

export interface TranslateTextResult {
  translatedText: string;
  provider: string;
  /**
   * WHICH ENGINE produced this text — census-telegraph T240's missing
   * `providerVersion`.
   *
   * `provider` is the vendor ('openai', 'mock'); this is the thing that
   * actually ran. They are two different questions and a stored translation
   * needs both: "OpenAI translated it" does not say whether it was the model
   * that was live last March or the one live today, and a corpus of stored
   * translations with no engine identity cannot be re-evaluated, compared or
   * selectively re-run after a model swap.
   *
   * It is taken FROM the call rather than written beside it — see
   * `OPENAI_TRANSLATION_MODEL` — so a model change cannot leave the recorded
   * version pointing at the previous one.
   */
  providerVersion: string;
}

export interface TranslationProvider {
  detectLanguage(text: string): Promise<DetectLanguageResult>;
  translateText(text: string, source: string, target: string): Promise<TranslateTextResult>;
}

// ── Config ────────────────────────────────────────────────────────────────────

export const TRANSLATION_ENABLED =
  (process.env.TRANSLATION_ENABLED ?? 'true').toLowerCase() !== 'false';

export const TRANSLATION_TIMEOUT_MS =
  Number(process.env.TRANSLATION_TIMEOUT_MS ?? 5000);

// ── Mock provider ─────────────────────────────────────────────────────────────

const MOCK_LANGUAGE_MAP: Record<string, string> = {
  'hola': 'es', 'bonjour': 'fr', 'ciao': 'it', 'hallo': 'de',
  'こんにちは': 'ja', '안녕': 'ko', '你好': 'zh', 'olá': 'pt',
  'привет': 'ru', 'مرحبا': 'ar', 'สวัสดี': 'th',
};

/**
 * The mock's engine identity. Bumped when its behaviour changes, so a fixture
 * corpus translated by an older mock is distinguishable from a current one.
 */
export const MOCK_TRANSLATION_VERSION = 'mock-1';

export class MockTranslationProvider implements TranslationProvider {
  async detectLanguage(text: string): Promise<DetectLanguageResult> {
    const lower = text.toLowerCase();
    for (const [word, lang] of Object.entries(MOCK_LANGUAGE_MAP)) {
      if (lower.includes(word)) return { language: lang, confidence: 'low' };
    }
    return { language: 'en', confidence: 'low' };
  }

  async translateText(text: string, source: string, target: string): Promise<TranslateTextResult> {
    return {
      translatedText: `[translated from ${source}] ${text}`,
      provider: 'mock',
      providerVersion: MOCK_TRANSLATION_VERSION,
    };
  }
}

// ── OpenAI provider ───────────────────────────────────────────────────────────

const ISO_LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', ja: 'Japanese',
  ko: 'Korean', zh: 'Chinese', pt: 'Portuguese', it: 'Italian', ru: 'Russian',
  ar: 'Arabic', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian', tl: 'Filipino',
  sv: 'Swedish', nl: 'Dutch', pl: 'Polish', tr: 'Turkish', hi: 'Hindi',
};

/**
 * The one place the translation model is named.
 *
 * Both calls below read it and `providerVersion` is set FROM it, so the engine
 * recorded against a stored translation is the engine that produced it by
 * construction rather than by a developer remembering to update two literals.
 */
export const OPENAI_TRANSLATION_MODEL = providerModel("openai", "gpt-5-mini");

export class OpenAITranslationProvider implements TranslationProvider {
  async detectLanguage(text: string): Promise<DetectLanguageResult> {
    const snippet = text.slice(0, 200);
    const completion = await getOpenAI().chat.completions.create({
      model: OPENAI_TRANSLATION_MODEL,
      messages: [
        {
          role: 'system',
          content:
            'You are a language detection utility. Respond with ONLY a JSON object: {"language":"<ISO 639-1 code>","confidence":"high"|"low"}. No other text.',
        },
        { role: 'user', content: snippet },
      ],
      max_completion_tokens: 200,
      reasoning_effort: 'minimal' as const,
    });
    try {
      const parsed = JSON.parse(completion.choices[0]?.message?.content?.trim() ?? '');
      if (!parsed || Array.isArray(parsed) || !isDetectedLanguage(parsed.language)) throw new Error('invalid_language_detection');
      return {
        language: parsed.language,
        confidence: parsed.confidence === 'high' ? 'high' : 'low',
      };
    } catch {
      throw new Error('invalid_language_detection');
    }
  }

  async translateText(text: string, source: string, target: string): Promise<TranslateTextResult> {
    const targetName = ISO_LANGUAGE_NAMES[target] ?? target;
    const completion = await getOpenAI().chat.completions.create({
      model: OPENAI_TRANSLATION_MODEL,
      messages: [
        {
          role: 'system',
          content: `Translate the following message to ${targetName}. Respond with ONLY the translated text, preserving tone and emoji. Do not add explanations.`,
        },
        { role: 'user', content: text },
      ],
      max_completion_tokens: 2000,
      reasoning_effort: 'minimal' as const,
    });
    const translated = completion.choices[0]?.message?.content?.trim();
    if (!translated) throw new Error('empty_response');
    return {
      translatedText: translated,
      provider: 'openai',
      providerVersion: OPENAI_TRANSLATION_MODEL,
    };
  }
}

// ── Provider factory ──────────────────────────────────────────────────────────

let _provider: TranslationProvider | null = null;

export function getSelfHostedTranslationProvider(): TranslationProvider {
  return new SelfHostedTranslationProvider();
}

export function getTranslationProvider(): TranslationProvider {
  if (_provider) return _provider;
  const name = (process.env.TRANSLATION_PROVIDER ?? 'self-hosted').toLowerCase();
  if (name === 'mock' && process.env.NODE_ENV === 'test') {
    _provider = new MockTranslationProvider();
  } else if (name === 'openai') {
    _provider = new OpenAITranslationProvider();
  } else if (name === 'self-hosted') {
    _provider = new SelfHostedTranslationProvider();
  } else {
    _provider = new SelfHostedTranslationProvider({});
  }
  return _provider;
}

export async function translatePreservingEntities(
  provider: TranslationProvider,
  text: string,
  source: string,
  target: string,
  beforeDispatch?: () => Promise<boolean>,
): Promise<TranslateTextResult> {
  if (text.length > 8_000) throw new Error('translation_input_limit');
  const protectedPattern = /(?:https?:\/\/|www\.)[^\s<>]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|@\[[^\]\r\n]+\]\([^\)\r\n]+\)|@[\p{L}\p{N}_]+|#[\p{L}\p{M}\p{N}_]+|\r\n|[\r\n]/gu;
  const fragments = [...text.matchAll(protectedPattern)];
  if (fragments.length > 32) throw new Error('translation_input_limit');
  let position = 0;
  let translatedText = '';
  let identity: TranslateTextResult | undefined;
  const deadline = Date.now() + TRANSLATION_TIMEOUT_MS;
  const translate = async (fragment: string) => {
    if (Date.now() >= deadline) throw new Error('translation_timeout');
    if (!/[\p{L}\p{N}]/u.test(fragment)) return fragment;
    const leading = fragment.match(/^\s*/u)![0];
    const trailing = fragment.match(/\s*$/u)![0];
    if (beforeDispatch && await beforeDispatch() !== true) throw new Error('translation_source_unavailable');
    if (Date.now() >= deadline) throw new Error('translation_timeout');
    const result = await provider.translateText(fragment.trim(), source, target);
    if (!result.translatedText?.trim() || result.translatedText.length > 32_000 || !result.providerVersion) throw new Error('translation_invalid_response');
    if (identity && (identity.provider !== result.provider || identity.providerVersion !== result.providerVersion)) throw new Error('translation_engine_changed');
    identity = result;
    return leading + result.translatedText.trim() + trailing;
  };
  for (const fragment of fragments) {
    translatedText += await translate(text.slice(position, fragment.index));
    translatedText += fragment[0];
    position = fragment.index! + fragment[0].length;
  }
  translatedText += await translate(text.slice(position));
  if (!identity) throw new Error('translation_no_prose');
  return { translatedText, provider: identity.provider, providerVersion: identity.providerVersion };
}

/**
 * Test-only: inject a custom provider and clear it after the test.
 * Never call this in production code.
 */
export function _setTestTranslationProvider(p: TranslationProvider | null): void {
  _provider = p;
}

/** ISO 639-1 → display name (e.g. 'es' → 'Spanish') */
export function languageDisplayName(iso: string): string {
  return ISO_LANGUAGE_NAMES[iso] ?? iso.toUpperCase();
}

// ── Translation validator ─────────────────────────────────────────────────────

export type ValidationFailureReason = 'empty' | 'too_short' | 'identical' | 'truncated';

export interface ValidationOutcome {
  valid: boolean;
  reason?: ValidationFailureReason;
}

/**
 * Sentence-terminal punctuation set (covers Latin, CJK, ellipsis, Devanagari
 * danda/double danda, and Arabic question mark / full stop).
 * A translation whose original ends with terminal punctuation but whose
 * translation does not is considered potentially truncated.
 */
const SENTENCE_TERMINAL_RE = /[.!?。！？…\u0964\u0965\u061F\u06D4]$/u;

/**
 * Languages whose script has no dedicated sentence-terminal punctuation mark
 * (sentences are conventionally separated by a space or simply run on) — rule
 * 4 must be skipped entirely for these, since it would otherwise reject every
 * translation whose source ends in a full stop.
 */
const NO_TERMINAL_PUNCT_LANGS = new Set(['th', 'lo', 'km', 'my']);

/**
 * Target languages whose scripts compress Latin source text hard (CJK) — a
 * correct, complete translation can legitimately be far shorter than 20% of
 * the source character count, so rule 2's floor is relaxed for them.
 */
const COMPACT_SCRIPT_LANGS = new Set(['zh', 'zh-TW', 'ja', 'ko']);
const COMPACT_SCRIPT_MIN_RATIO = 0.08;
const DEFAULT_MIN_RATIO = 0.2;

/**
 * validateTranslation — returns whether a translation result is safe to show.
 *
 * Rules (in order):
 *  1. Non-empty / non-whitespace
 *  2. At least `minRatio` (20%, or 8% for compact CJK targets) the character
 *     length of the original
 *  3. Not character-identical to the original (no-op translation)
 *  4. If original ends with sentence-terminal punctuation, translation must
 *     too (guards against mid-sentence truncation) — skipped for target
 *     languages whose script has no terminal punctuation at all
 *
 * @param targetLanguage - ISO 639-1 (or zh-TW) code of the translation's
 *   target language. Optional for backward compatibility; when omitted,
 *   rules 2 and 4 fall back to their previous language-agnostic behavior.
 *
 * Privacy: callers must never log the original or translated text themselves.
 */
export function validateTranslation(
  original: string,
  translated: string,
  targetLanguage?: string,
): ValidationOutcome {
  const origTrimmed = original.trim();
  const transTrimmed = translated.trim();

  if (!transTrimmed) {
    return { valid: false, reason: 'empty' };
  }

  const minRatio = targetLanguage && COMPACT_SCRIPT_LANGS.has(targetLanguage)
    ? COMPACT_SCRIPT_MIN_RATIO
    : DEFAULT_MIN_RATIO;

  if (origTrimmed.length > 0 && transTrimmed.length < origTrimmed.length * minRatio) {
    return { valid: false, reason: 'too_short' };
  }

  if (transTrimmed === origTrimmed) {
    return { valid: false, reason: 'identical' };
  }

  const skipTerminalCheck = !!targetLanguage && NO_TERMINAL_PUNCT_LANGS.has(targetLanguage);
  if (
    !skipTerminalCheck &&
    SENTENCE_TERMINAL_RE.test(origTrimmed) &&
    !SENTENCE_TERMINAL_RE.test(transTrimmed)
  ) {
    return { valid: false, reason: 'truncated' };
  }

  return { valid: true };
}

/** For unit tests — inject a custom provider. */
export function _setTranslationProvider(p: TranslationProvider): void {
  _provider = p;
}
export function _clearTranslationProvider(): void {
  _provider = null;
}

function isDetectedLanguage(value: unknown): value is string {
  return typeof value === 'string'
    && /^[a-z]{2}(?:-[a-z0-9]{2,8})*$/i.test(value)
    && new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(value) !== undefined;
}

/** "Vietnamese" → "vi", for a label that was stored or built with the English name of the language. */
export const languageCodeOf = (name: string): string | undefined =>
  Object.keys(ISO_LANGUAGE_NAMES).find((iso) => ISO_LANGUAGE_NAMES[iso] === name);
