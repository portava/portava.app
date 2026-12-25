/** What memoryNarrativeLanguages.ts needs for Korean, which writes its particles behind a word. */

/** Particles that join and say nothing: none that means "until", "only", "also" or "not". */
export const KOREAN_PARTICLES = ["에서의", "에서", "에", "의", "으로", "로", "과", "와", "이", "가", "은", "는", "을", "를", "인", "이에요", "예요", "입니다"] as const;

/** "다낭에서" as "다낭" and "에서", when what stands before the particle is one of the `known` words. "1명과 함께한" says what "1명과 함께" says. */
export function withoutParticle(word: string, known: ReadonlySet<string>): string[] {
  if (word === "함께한") return ["함께"];
  if (known.has(word)) return [word];
  const particle = KOREAN_PARTICLES.find((one) => word.endsWith(one) && known.has(word.slice(0, -one.length)));
  return particle === undefined ? [word] : [word.slice(0, -particle.length), particle];
}
