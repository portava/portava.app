/**
 * What tells Spanish, Portuguese and French from the English of a phone or a library. They share its letters, and
 * "No se pudo guardar" has none that English lacks, but hardly a sentence is without one of the small words: articles,
 * prepositions, "se", "que". In small letters, so that "Los Angeles" is no Spanish, or as the first word; and no word that
 * English has too ("no", "do", "as", "plus"). For errorText.ts.
 */
const words = (letters: string, first: string, list: string): RegExp =>
  new RegExp(`[${letters}]|^(?:${first})\\s|(?:^|[\\s(“«])(?:${list})(?=[\\s,.;:!?)”»…]|$)`);

/** "duplicado", "confirmadas", in Spanish and Portuguese. */
const PARTICIPLE = '[a-z]{3,}(?:ad|id)[oa]s?';

export const SMALL_WORDS = {
  es: words('¿¡ñáéíóúü', 'El|La|Un|Una|Tu|Tus|Est[eao]s?|Es|Hay|Se|Ya',
    `el|la|los|las|un|una|del?|al|que|se|por|para|tu|tus|su|sus|est[eoa]s?|es|hay|y|lo|te|fue|ser|ha|han|[Pp]uedes?|ya|tiene|${PARTICIPLE}|[Vv]uelve|[Cc]ontacta|acepta|siguen|disponibles?|[Dd]emasiad[oa]s?|[Ee]lige|necesita|existe|cambiaron|obligatorios?`),
  pt: words('ãõçáéíóúâêôàü', 'Os?|Uma?|Seus?|Suas?|Est[ea]s?',
    `d[ae]s?|dos|nas?|nos|em|uma?|para|por|com|que|os?|aos?|seus?|suas?|est[ea]s?|ess[ea]s?|foi|ou|ser|sem|pelo|pela|${PARTICIPLE}|novamente|demais|[a-z]{3,}ou|deu|precisa|[Ff]altam?|[Nn]enhum|[Mm]uit[oa]s?|[Ee]scolha|[Aa]tualize`),
  fr: words('éèêàâçîïôûùœ', 'Les?|La|Une?|Des|Vous|Votre|Vos|Ce|Cette|Ces|Il|Elle',
    "les?|la|une?|des?|du|et|est|pour|par|avec|que|qui|vous|votre|vos|ne|ce|cette|ces|au|aux|dans|sont|non|aucune?|[Tt]rop|[Vv]euillez|vide|introuvables?|indisponibles?|inconnue?s?|valeurs?|(?:[cdjlmnstCDJLMNST]|[Qq]u)’[^\\s]+"),
} as const;

/** "Please try again." in the five languages that came last, for TRY_AGAIN_AT_END. */
export const TRY_AGAIN: readonly string[] = [
  '(?:por favor, )?(?:(?:inténtalo|vuelve a intentarlo)(?: (?:de nuevo|otra vez))?(?: (?:más (?:tarde|adelante)|(?:en|dentro de) (?:un momento|un rato|unos minutos)))?|reintentar)',
  '(?:por favor, )?(?:tente(?: (?:novamente|de novo|outra vez))?(?: (?:mais tarde|em instantes|daqui a pouco|em alguns (?:minutos|instantes)))?|tentar novamente)',
  '(?:veuillez |merci de )?réessaye[rz](?: (?:plus tard|dans un (?:instant|moment)|dans quelques (?:instants|minutes)))?',
  '(?:(?:しばらく|少し)してから|数分後に|(?:あとで|後で|のちほど))?、?(?:もう一度|再度)?(?:お試し|再試行して)ください', '再試行',
  '(?:โปรด|กรุณา)?ลอง(?:อีกครั้ง|ใหม่)(?:ใน(?:อีกสักครู่|อีกไม่กี่นาที|ภายหลัง)|ภายหลัง)?',
];
