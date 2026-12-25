/**
 * Spanish and Portuguese have the article in front of a time in the plural, "a las 14:05", "às 14:05", but the singular for the
 * hour after one: "a la 1:05", "à 1:05". The texts are written with the plural, and it goes here when the value is such a time.
 * Only the article of our own text changes, in front of a placeholder, never what somebody typed. The server has the same rule.
 */
const PLURAL_ARTICLE: Readonly<Record<string, RegExp | undefined>> = {
  es: /(^|[\s(“¿¡])([Ll]a)s (?=\{(\w+)\})/g,
  pt: /(^|[\s(“])([Àà]|[Dd]a|[Aa])s (?=\{(\w+)\})/g,
};
const HOUR_OF_ONE = /^0?1[:h]\d\d/;

/** The text before its values go in. */
export function articleOfTime(locale: string, template: string, params: Readonly<Record<string, unknown>>): string {
  const plural = PLURAL_ARTICLE[locale];
  return !plural ? template : template.replace(plural, (whole, before: string, article: string, name: string) =>
    HOUR_OF_ONE.test(String(params[name] ?? '')) ? `${before}${article} ` : whole);
}
