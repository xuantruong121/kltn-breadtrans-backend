/**
 * Read-aloud feedback (owner 2026-12-18: it was praise and filler, and once
 * invented a mistake). What was wrong is written by code from the measured
 * words; the model only gives one tip per marked word.
 */
import {
  buildPronunciationTipsPrompt,
  phonemeScores,
  pronunciationEvidence,
  pronunciationSuggestions,
  pronunciationSummary,
  weakPhonemes,
} from './speaking-pronunciation-feedback';

const word = (text: string, score: number, omitted = false) => ({
  word: text,
  accuracyScore: omitted ? 0 : score,
  errorType: omitted ? ('Omission' as const) : ('None' as const),
  isCorrect: !omitted && score >= 60,
});

const current = [
  word('You', 95),
  { ...word('show', 45), weakPhonemes: ['ʃ'] },
  word('book', 70),
  word('card.', 90),
  word('desk.', 0, true),
];
const previous = [
  word('You', 95),
  word('show', 40),
  word('book', 95),
  word('card.', 50),
  word('desk.', 90),
];

describe('read-aloud feedback evidence', () => {
  const evidence = pronunciationEvidence(current, previous);

  it('separates words left out from words read weakly', () => {
    expect(evidence.omitted.map((w) => w.word)).toEqual(['desk']);
    expect(evidence.weak.map((w) => w.word)).toEqual(['show', 'book']);
  });

  it('knows what was fixed and what stayed wrong since last time', () => {
    expect(evidence.fixed).toEqual(['card']);
    expect(evidence.repeated).toEqual(['show']);
  });

  it('names a word Azure flags even when it scores above the pass mark', () => {
    const flagged = pronunciationEvidence([
      word('Gate', 97),
      { ...word('12', 88), errorType: 'Mispronunciation' as const },
    ]);
    expect(pronunciationSummary(flagged, 99)).toBe(
      'Đọc chưa đúng 1 từ: “12” (88%).',
    );
  });

  it('names every problem in the summary, with no praise', () => {
    const summary = pronunciationSummary(evidence, 99);
    expect(summary).toBe(
      'Bỏ sót 1 từ: “desk”. Đọc chưa đúng 2 từ: “show” (45%), “book” (70%). ' +
        'So với lần trước đã sửa được: “card”. Vẫn sai như lần trước: “show”.',
    );
  });

  it('says so when nothing is marked, and mentions broken-up reading', () => {
    const clean = pronunciationEvidence([word('Hello', 92), word('there', 88)]);
    expect(pronunciationSummary(clean, 55)).toBe(
      'Cả 2 từ đều đạt từ 80% trở lên. Bạn đọc còn ngắt quãng (độ trôi chảy 55%).',
    );
  });

  it('keeps a tip only for a word that is marked', () => {
    const reply = JSON.stringify({
      tips: [
        { word: 'Show', tip: 'Chu môi khi phát âm âm đầu.' },
        { word: 'the', tip: 'Đọc rõ hơn trước nguyên âm.' },
        { word: 'book', tip: 'Good job' },
      ],
    });
    expect(pronunciationSuggestions(reply, evidence)).toEqual([
      'Đọc lại chậm và đủ câu, đừng bỏ sót “desk”.',
      '“show” (45%, âm /ʃ/ yếu): Chu môi khi phát âm âm đầu.',
    ]);
  });

  it('sends the model only the weak words and their weak sounds', () => {
    const prompt = buildPronunciationTipsPrompt(
      'You show book card.',
      evidence,
    );
    expect(prompt).toContain(
      '[{"word":"show","score":45,"sounds":["ʃ"]},{"word":"book","score":70}]',
    );
  });

  it('keeps every sound Azure names with its score, in reading order', () => {
    expect(
      phonemeScores([
        { Phoneme: 'ɪ', AccuracyScore: 35.4 },
        { Phoneme: 'k', PronunciationAssessment: { AccuracyScore: 62 } },
        { Phoneme: '', AccuracyScore: 5 },
        { Phoneme: 't' },
      ]),
    ).toEqual([
      { sound: 'ɪ', score: 35 },
      { sound: 'k', score: 62 },
    ]);
    expect(phonemeScores(undefined)).toEqual([]);
  });

  const show = pronunciationEvidence([
    {
      ...word('show', 45),
      weakPhonemes: ['ʃ'],
      phonemes: [
        { sound: 'ʃ', score: 20 },
        { sound: 'oʊ', score: 95 },
      ],
    },
  ]);

  it('gives the model every sound score and asks for a phrase to practise', () => {
    const prompt = buildPronunciationTipsPrompt('You show.', show);
    expect(prompt).toContain(
      '"phonemes":[{"sound":"ʃ","score":20},{"sound":"oʊ","score":95}]',
    );
    expect(prompt).toContain('"practice"');
    expect(prompt).toContain('trọng âm hay ngữ điệu');
  });

  it('adds the practice phrase only when it is English and uses the word', () => {
    const line = (practice: string) =>
      pronunciationSuggestions(
        JSON.stringify({
          tips: [{ word: 'show', tip: 'Chu môi ở âm đầu.', practice }],
        }),
        show,
      )[0];
    const bare = '“show” (45%, âm /ʃ/ yếu): Chu môi ở âm đầu.';
    expect(line('Show me.')).toBe(`${bare} Luyện: “Show me.”`);
    expect(line('a shower')).toBe(bare);
    expect(line('show cho tôi xem')).toBe(bare);
  });

  it('keeps a long tip up to 400 characters and drops a longer one', () => {
    const tips = (length: number) =>
      pronunciationSuggestions(
        JSON.stringify({
          tips: [{ word: 'show', tip: 'ừ'.repeat(length) }],
        }),
        show,
      );
    expect(tips(400)).toHaveLength(1);
    expect(tips(401)).toEqual([]);
  });

  it('keeps the low sounds Azure names, and nothing when it names none', () => {
    expect(
      weakPhonemes([
        { Phoneme: 'ʃ', AccuracyScore: 20 },
        { Phoneme: 'oʊ', PronunciationAssessment: { AccuracyScore: 95 } },
        { Phoneme: '', AccuracyScore: 5 },
      ]),
    ).toEqual(['ʃ']);
    expect(weakPhonemes(undefined)).toEqual([]);
  });

  it('names a sound just under the pass mark, weakest first, two at most', () => {
    expect(
      weakPhonemes([
        { Phoneme: 'ɚ', AccuracyScore: 79 },
        { Phoneme: 'j', AccuracyScore: 80 },
        { Phoneme: 'ʃ', AccuracyScore: 30 },
        { Phoneme: 'θ', AccuracyScore: 50 },
      ]),
    ).toEqual(['ʃ', 'θ']);
    expect(weakPhonemes([{ Phoneme: 'ɚ', AccuracyScore: 79 }])).toEqual(['ɚ']);
  });
});
