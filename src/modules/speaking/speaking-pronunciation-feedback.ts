/**
 * Written feedback of a read-aloud recording. Pure. What was wrong comes from
 * the measured words; the model is only asked how to fix each weak word, and a
 * tip about any other word is dropped.
 */
import type { WordAssessment } from '../ai/strategies/ai-evaluator.interface';

/** Under this accuracy the result marks a word, so feedback names it. */
export const PASS_SCORE = 80;
const MAX_LISTED = 8;
const MAX_TIPS = 3;

export type MarkedWord = {
  word: string;
  score: number;
  sounds: string[];
  phonemes?: NonNullable<WordAssessment['phonemes']>;
};

export type PronunciationEvidence = {
  total: number;
  omitted: MarkedWord[];
  weak: MarkedWord[];
  /** Marked last time and fine now. */
  fixed: string[];
  /** Marked both times. */
  repeated: string[];
};

type AzurePhoneme = {
  Phoneme?: string;
  AccuracyScore?: number;
  PronunciationAssessment?: { AccuracyScore?: number };
};

/** The named and scored sounds of one word, in reading order. */
export function phonemeScores(phonemes?: AzurePhoneme[]) {
  return (phonemes ?? []).flatMap((p) => {
    const score = p.PronunciationAssessment?.AccuracyScore ?? p.AccuracyScore;
    return p.Phoneme && score !== undefined
      ? [{ sound: p.Phoneme, score: Math.round(score) }]
      : [];
  });
}

/** The sounds under the pass mark, weakest first, two at most. */
export function weakPhonemes(phonemes?: AzurePhoneme[]): string[] {
  const names = phonemeScores(phonemes)
    .filter((p) => p.score < PASS_SCORE)
    .sort((a, b) => a.score - b.score)
    .map((p) => p.sound);
  return [...new Set(names)].slice(0, 2);
}

const bare = (word: string) =>
  word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const omitted = (w: WordAssessment) =>
  w.errorType === 'Omission' || w.errorType === 'Unspoken';
// The result marks a low score and also a word Azure flags despite its score.
const marked = (w: WordAssessment) =>
  omitted(w) ||
  w.errorType === 'Mispronunciation' ||
  w.accuracyScore < PASS_SCORE;

/** The n-th "the" of one reading is the n-th "the" of the other. */
function byOccurrence(words: WordAssessment[]) {
  const seen = new Map<string, number>();
  return words.map((w) => {
    const name = bare(w.word).toLowerCase();
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return { key: `${name}#${n}`, word: w };
  });
}

const unique = (words: string[]) => [...new Set(words)];

export function pronunciationEvidence(
  words: WordAssessment[],
  previousWords?: WordAssessment[],
): PronunciationEvidence {
  const toMarked = (w: WordAssessment): MarkedWord => ({
    word: bare(w.word),
    score: Math.round(w.accuracyScore),
    sounds: w.weakPhonemes ?? [],
    ...(w.phonemes?.length ? { phonemes: w.phonemes } : {}),
  });
  const before = new Map(
    byOccurrence(previousWords ?? []).map((e) => [e.key, marked(e.word)]),
  );
  const now = byOccurrence(words);
  const names = (keep: (e: (typeof now)[number]) => boolean) =>
    unique(now.filter(keep).map((e) => bare(e.word.word)));
  return {
    total: words.length,
    omitted: words.filter(omitted).map(toMarked),
    weak: words.filter((w) => !omitted(w) && marked(w)).map(toMarked),
    fixed: names((e) => !marked(e.word) && before.get(e.key) === true),
    repeated: names((e) => marked(e.word) && before.get(e.key) === true),
  };
}

function listed(words: string[]) {
  const shown = words.slice(0, MAX_LISTED).join(', ');
  const rest = words.length - MAX_LISTED;
  return rest > 0 ? `${shown} và ${rest} từ khác` : shown;
}

const quoted = (word: string) => `“${word}”`;

export function pronunciationSummary(
  evidence: PronunciationEvidence,
  fluency?: number,
): string {
  const { total, omitted, weak, fixed, repeated } = evidence;
  const sentences: string[] = [];
  if (omitted.length)
    sentences.push(
      `Bỏ sót ${omitted.length} từ: ${listed(omitted.map((w) => quoted(w.word)))}.`,
    );
  if (weak.length)
    sentences.push(
      `Đọc chưa đúng ${weak.length} từ: ${listed(weak.map((w) => `${quoted(w.word)} (${w.score}%)`))}.`,
    );
  if (!omitted.length && !weak.length)
    sentences.push(`Cả ${total} từ đều đạt từ ${PASS_SCORE}% trở lên.`);
  if (fixed.length)
    sentences.push(
      `So với lần trước đã sửa được: ${listed(fixed.map(quoted))}.`,
    );
  if (repeated.length)
    sentences.push(`Vẫn sai như lần trước: ${listed(repeated.map(quoted))}.`);
  if (fluency !== undefined && fluency < 70)
    sentences.push(
      `Bạn đọc còn ngắt quãng (độ trôi chảy ${Math.round(fluency)}%).`,
    );
  return sentences.join(' ');
}

/** The weak words worth a tip: repeated ones first, then the lowest scores. */
function tipWords(evidence: PronunciationEvidence): MarkedWord[] {
  const again = (w: MarkedWord) => (evidence.repeated.includes(w.word) ? 0 : 1);
  return [...evidence.weak]
    .sort((a, b) => again(a) - again(b) || a.score - b.score)
    .slice(0, MAX_TIPS);
}

export function buildPronunciationTipsPrompt(
  targetText: string,
  evidence: PronunciationEvidence,
): string {
  const words = tipWords(evidence).map((w) => ({
    word: w.word,
    score: w.score,
    ...(w.sounds.length ? { sounds: w.sounds } : {}),
    ...(w.phonemes ? { phonemes: w.phonemes } : {}),
  }));
  return `Học viên người Việt vừa đọc câu tiếng Anh: ${JSON.stringify(targetText)}
Máy chấm phát âm đánh dấu các từ sau (score 0-100; phonemes là điểm từng âm IPA theo thứ tự đọc; sounds là các âm bị chấm thấp):
${JSON.stringify(words)}
Với mỗi từ:
- "tip": mẹo sửa bằng tiếng Việt có dấu, tối đa 50 từ. Nói rõ cách đặt môi, lưỡi, hơi cho đúng âm bị chấm thấp; âm đó ở đầu, giữa hay cuối từ; dễ nhầm với âm tiếng Việt nào.
- "practice": một cụm tiếng Anh ngắn 2-5 từ có chứa đúng từ đó để đọc lại.
Không khen, không động viên, không nêu lỗi ngoài danh sách, không kết luận học viên sai trọng âm hay ngữ điệu vì máy không đo hai mục này.
Trả về JSON duy nhất: {"tips":[{"word":"...","tip":"...","practice":"..."}]}`;
}

const hasVietnameseDiacritics = (text: string) =>
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
    text,
  );

/** A short English phrase that holds the word, or "". */
function practicePhrase(value: unknown, word: string): string {
  const phrase = typeof value === 'string' ? value.trim() : '';
  if (phrase.length > 80 || hasVietnameseDiacritics(phrase)) return '';
  const holds = phrase
    .split(/\s+/)
    .some((w) => bare(w).toLowerCase() === word.toLowerCase());
  return holds ? phrase : '';
}

/** `reply` is the model's JSON (or ""); a tip it did not give is not made up. */
export function pronunciationSuggestions(
  reply: string,
  evidence: PronunciationEvidence,
): string[] {
  const suggestions: string[] = [];
  if (evidence.omitted.length)
    suggestions.push(
      `Đọc lại chậm và đủ câu, đừng bỏ sót ${listed(evidence.omitted.map((w) => quoted(w.word)))}.`,
    );
  if (!reply) return suggestions;
  const parsed = JSON.parse(reply) as { tips?: unknown };
  const tips = Array.isArray(parsed.tips)
    ? (parsed.tips as Array<{
        word?: unknown;
        tip?: unknown;
        practice?: unknown;
      }>)
    : [];
  for (const w of tipWords(evidence)) {
    const found = tips.find(
      (t) =>
        typeof t?.word === 'string' &&
        bare(t.word).toLowerCase() === w.word.toLowerCase(),
    );
    const tip = typeof found?.tip === 'string' ? found.tip.trim() : '';
    if (!tip || tip.length > 400 || !hasVietnameseDiacritics(tip)) continue;
    const sounds = w.sounds.length
      ? `, âm ${w.sounds.map((s) => `/${s}/`).join(' ')} yếu`
      : '';
    const practice = practicePhrase(found?.practice, w.word);
    suggestions.push(
      `${quoted(w.word)} (${w.score}%${sounds}): ${tip}` +
        (practice ? ` Luyện: ${quoted(practice)}` : ''),
    );
  }
  return suggestions;
}
