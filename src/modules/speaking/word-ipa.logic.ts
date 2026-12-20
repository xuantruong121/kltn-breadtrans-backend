/**
 * IPA under the words of a graded Speaking answer (owner 2026-12-07). The
 * local dictionary has 610 entries and lacks words such as "tour" and "city",
 * so the model supplies the transcription once per word and Redis keeps it.
 *
 * Pure: no Redis, no model call. The service loads the cache, asks the model
 * for the words missing from it and stores what passes these checks.
 */

export const MAX_IPA_WORDS = 40;
/** Model calls one learner may start per quota day; past it only cached words are answered. */
export const IPA_MODEL_CALLS_PER_DAY = 20;
/** A cached transcription is kept this long (seconds). */
export const IPA_CACHE_TTL_SECONDS = 90 * 86_400;

const WORD_PATTERN = /^[A-Za-z][A-Za-z'-]{0,29}$/;
// ASCII letters, IPA Extensions, spacing modifiers (stress, length), the few
// IPA letters that sit elsewhere (æ ð ŋ θ), stress dots and brackets for
// optional sounds, and three combining marks (syllabic, nasal, tie bar). No
// digits, no other combining marks (so no decomposed Vietnamese), no punctuation.
const IPA_BODY = new RegExp(
  '^(?:[A-Za-z\\u00E6\\u00F0\\u014B\\u03B8\\u0250-\\u02FF\\u1D00-\\u1D7F.() ]|\\u0329|\\u0303|\\u0361)+$',
);
const IPA_MAX_LENGTH = 40;

export const ipaCacheKey = (word: string) => `speaking:ipa:v1:${word}`;
export const ipaDailyCallsKey = (userId: number, dayKey: string) =>
  `speaking:ipa-calls:${userId}:${dayKey}`;

/** The words worth asking about: valid single words, lower case, no repeats, at most MAX_IPA_WORDS. */
export function normalizeIpaWords(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const word = item.trim().toLowerCase();
    if (!WORD_PATTERN.test(word)) continue;
    seen.add(word);
    if (seen.size >= MAX_IPA_WORDS) break;
  }
  return [...seen];
}

export const IPA_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { word: { type: 'string' }, ipa: { type: 'string' } },
        required: ['word', 'ipa'],
      },
    },
  },
  required: ['items'],
};

export function buildIpaRequest(words: string[]) {
  return {
    systemInstruction: [
      'You give the standard General American pronunciation of English words as IPA.',
      'Return one item per requested word, using the word exactly as requested.',
      'ipa is the transcription between slashes, for example /ˈtaɪtən/. Use the same notation style for every word: stress marks ˈ and ˌ, length mark ː, r-coloured vowels as in "ɝ" and "ɚ", "ɹ" for the r sound.',
      'Give the most common pronunciation of the word on its own. Do not add anything else.',
    ].join(' '),
    prompt: JSON.stringify({ words }),
    responseSchema: IPA_SCHEMA,
    temperature: 0,
    timeoutMs: 15_000,
    failoverOnTimeout: true,
  };
}

/** One transcription as stored and shown: between slashes, or undefined when it does not pass. */
export function cleanIpa(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const body = value
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .trim();
  if (!body || body.length > IPA_MAX_LENGTH) return undefined;
  if (!IPA_BODY.test(body)) return undefined;
  return `/${body}/`;
}

/** One spelling for r: the model writes ɹ where the dictionary writes r. */
export const plainR = (ipa: string) => ipa.replace(/ɹ/g, 'r');

/**
 * The dictionary's transcription of each headword. A word read two ways
 * ("project", noun or verb) is left out: nothing here says which was read.
 */
export function dictionaryIpa(
  rows: Array<{ headword: string; ipaUs: string | null }>,
): Record<string, string> {
  const found = new Map<string, Set<string>>();
  for (const row of rows) {
    const ipa = cleanIpa(row.ipaUs);
    if (ipa)
      found.set(
        row.headword,
        (found.get(row.headword) ?? new Set()).add(plainR(ipa)),
      );
  }
  return Object.fromEntries(
    [...found]
      .filter(([, readings]) => readings.size === 1)
      .map(([word, readings]) => [word, [...readings][0]]),
  );
}

/** The model's reply, checked item by item. A word nobody asked for, or a bad transcription, is dropped. */
export function parseIpaReply(
  text: string,
  requested: string[],
): Record<string, string> {
  let data: { items?: unknown };
  try {
    data = JSON.parse(text) as { items?: unknown };
  } catch {
    return {};
  }
  if (!Array.isArray(data?.items)) return {};
  const asked = new Set(requested);
  const out: Record<string, string> = {};
  for (const item of data.items as Array<Record<string, unknown>>) {
    const word =
      typeof item?.word === 'string' ? item.word.trim().toLowerCase() : '';
    const ipa = cleanIpa(item?.ipa);
    if (word && asked.has(word) && ipa && !(word in out)) out[word] = ipa;
  }
  return out;
}
