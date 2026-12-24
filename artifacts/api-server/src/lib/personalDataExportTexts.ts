/**
 * What a person's own data file says about itself, in the language they use the app in: the name of each section, what
 * is left out of it and why, and what the file does not hold. The data, its keys and the codes in it stay as stored.
 */
import { SOURCE_LOCALE, type ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import { storedText } from "../i18n/stored.js";
import type { PersonalDataExport } from "./personalDataExport.js";

export function exportForReader(locale: ServerLocale, file: PersonalDataExport): PersonalDataExport {
  if (locale === SOURCE_LOCALE) return file;
  const note = (english: string) => storedText(locale, "dataExport", english);
  return {
    ...file, notIncluded: file.notIncluded.map(note),
    sections: file.sections.map((section) => ({
      ...section, label: trName(locale, "dataExport", section.key, section.label),
      ...(section.omitted ? { omitted: note(section.omitted) } : {}),
    })),
  };
}
