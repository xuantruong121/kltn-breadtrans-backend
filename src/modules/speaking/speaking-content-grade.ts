/**
 * Content of a free Speaking answer (owner 2026-11-13: an answer about
 * something else still scored 6.9, because only pronunciation was assessed).
 *
 * For a free answer (respond to a question, express an opinion, describe a
 * picture, respond using information) Gemini reads what Azure heard and the
 * task, and returns whether the answer does the task, a 0-10 content score and
 * one Vietnamese sentence. The total is the mean of pronunciation and content;
 * an answer whose content is under 3 (always so when it is off topic) totals
 * at most 3, so clear pronunciation of something else cannot score well.
 *
 * Pure: the model call is injected, everything else is plain data. When the
 * call fails the result says so and the total is pronunciation alone; a
 * missing content grade is never shown as a number.
 */
import type { PronunciationFeedback } from '../ai/strategies/ai-evaluator.interface';

export const CONTENT_RELEVANCE = ['ON_TASK', 'PARTIAL', 'OFF_TOPIC'] as const;
export type ContentRelevance = (typeof CONTENT_RELEVANCE)[number];

/** Below this content score the total is capped (owner choice 2026-11-13). */
export const CONTENT_FLOOR = 3;
/** The highest content score an OFF_TOPIC answer can keep. */
export const OFF_TOPIC_CONTENT_MAX = 2;

/**
 * How sound the main sentence of the answer is (owner 2026-12-07: "The city to
 * start at 5:00" scored content 8 because only the information was judged).
 */
export const GRAMMAR_LEVELS = ['OK', 'MINOR_ERRORS', 'CLEAR_ERRORS'] as const;
export type GrammarLevel = (typeof GRAMMAR_LEVELS)[number];
/** The highest content score an answer with a clearly broken sentence keeps. */
export const GRAMMAR_CLEAR_ERROR_CONTENT_MAX = 6;
const CORRECTED_SENTENCE_MAX_LENGTH = 300;

export type SpeakingContentTask = {
  taskType: string | null;
  /** The question, the opinion prompt or the picture instruction. */
  targetText: string;
  /** The picture of a describe-picture task; sent to the model with the answer. */
  imageUrl?: string | null;
  /** The schedule, notice or table of a respond-using-information task. */
  stimulus?: { title: string | null; content: string | null } | null;
};

/** One mistake of a free answer: the words said, the fix and why. */
export type ContentError = {
  original: string;
  corrected: string;
  explanation: string;
};

const MAX_ERRORS = 3;
const EXPLANATION_MAX_LENGTH = 240;

export type SpeakingContentGrade =
  | {
      status: 'GRADED';
      relevance: ContentRelevance;
      score: number;
      comment: string;
      /** Absent when the model did not say, or said something unknown. */
      grammar?: GrammarLevel;
      /** True when the grammar limit lowered the score. */
      grammarCapped?: boolean;
      /** The answer rewritten as correct English; absent when it needs no change. */
      correctedSentence?: string;
      /** Mistakes quoted from the transcript; absent when there are none. */
      errors?: ContentError[];
    }
  | { status: 'UNAVAILABLE'; reason: string };

export const SPEAKING_CONTENT_SCHEMA = {
  type: 'object',
  properties: {
    taskRelevance: { type: 'string', enum: [...CONTENT_RELEVANCE] },
    contentScore: { type: 'integer' },
    grammar: { type: 'string', enum: [...GRAMMAR_LEVELS] },
    comment: { type: 'string' },
    correctedSentence: { type: 'string' },
    errors: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          original: { type: 'string' },
          corrected: { type: 'string' },
          explanation: { type: 'string' },
        },
        required: ['original', 'corrected', 'explanation'],
      },
    },
  },
  required: ['taskRelevance', 'contentScore', 'grammar', 'comment'],
};

/** The highest content score of a description with a claim the picture contradicts. */
export const PICTURE_MISMATCH_CONTENT_MAX = 6;

/**
 * With a picture the model first says what it sees and which claims of the
 * answer are not in it (propertyOrdering keeps them before the score): asked
 * for the score alone it gave 9 and 10 to a description of another action in
 * the same room (checked 2026-12-16).
 */
const SPEAKING_PICTURE_CONTENT_SCHEMA = {
  type: 'object',
  properties: {
    pictureShows: { type: 'string' },
    mismatches: { type: 'array', items: { type: 'string' } },
    ...SPEAKING_CONTENT_SCHEMA.properties,
  },
  required: ['pictureShows', 'mismatches', ...SPEAKING_CONTENT_SCHEMA.required],
  propertyOrdering: [
    'pictureShows',
    'mismatches',
    ...Object.keys(SPEAKING_CONTENT_SCHEMA.properties),
  ],
};

const TASK_GUIDE: Record<string, string> = {
  RESPOND_TO_QUESTION:
    'The learner answers a spoken question. ON_TASK: the answer gives the information the question asks for (any plausible answer counts; there is no fixed right answer).',
  EXPRESS_OPINION:
    'The learner gives an opinion on the prompt. ON_TASK: a clear position on this prompt with at least one reason.',
  DESCRIBE_PICTURE:
    'The learner describes a picture. You cannot see the picture: judge only whether the answer describes a scene that fits the instruction (people, place, actions), not whether every detail is right.',
  RESPOND_USING_INFORMATION:
    'The learner answers a question using the information given. ON_TASK: the answer uses that information correctly.',
};

/** Guide for a describe-picture task whose picture goes with the request. */
const DESCRIBE_ATTACHED_PICTURE_GUIDE = [
  'The learner describes the attached picture. The task text is only the instruction and is never evidence of what the picture shows.',
  'First fill pictureShows: one English sentence with the number of people, the main action and the place, from the picture alone. Then fill mismatches: every person, count or action the answer claims that is false for this picture, one short item each; leave it empty only when nothing the answer says is false. Something the answer leaves out is not a mismatch.',
  'ON_TASK: the answer gets the main action right and claims no person or action that is absent from the picture; details may be left out.',
  'PARTIAL, contentScore at most 6: the right kind of place, but the main action is missing or wrong, or the answer claims a person or action that is not in the picture, or it is too general to tell this picture from another one in the same place.',
  'OFF_TOPIC: a different scene, or the answer only repeats the instruction.',
  'When a claim does not match the picture, the comment says which one and what the picture shows instead.',
].join(' ');

/** The request to send to the model for one answer. */
export function buildSpeakingContentRequest(
  task: SpeakingContentTask,
  transcript: string,
) {
  const stimulus = task.stimulus?.content?.trim()
    ? {
        title: task.stimulus.title ?? null,
        content: task.stimulus.content.trim(),
      }
    : null;
  const imageUrl =
    task.taskType === 'DESCRIBE_PICTURE'
      ? task.imageUrl || undefined
      : undefined;
  return {
    ...(imageUrl ? { imageUrl } : {}),
    systemInstruction: [
      'You grade the CONTENT of a short spoken English answer by a Vietnamese learner (beginner to intermediate) in a practice app.',
      'Pronunciation is graded elsewhere: ignore accent and ignore small transcription slips.',
      'The transcript is what speech recognition heard, without punctuation guarantees.',
      'Return taskRelevance: ON_TASK (does what the task asks), PARTIAL (on the topic but misses part of it, or too short to answer it), OFF_TOPIC (about something else, or does not answer at all).',
      'Return contentScore, an integer 0-10: how well the answer does the task, with simple correct grammar and enough detail for a short practice answer. A one-line correct answer to a simple question can score 7-8. OFF_TOPIC scores 0-2.',
      'Return grammar for the main sentence of the answer as written in the transcript: OK (grammatical, or a short fragment that is a natural spoken answer such as "At five in the evening"), MINOR_ERRORS (a small slip a listener still understands, such as a missing article or a missing -s), CLEAR_ERRORS (the main sentence is broken, such as a missing finite verb or an infinitive in place of the verb: "The city to start at 5:00").',
      'Return comment: at most TWO short sentences in Vietnamese with diacritics: what the answer did answer, what this task still needs, and one concrete thing to do next. No praise or encouragement. Quote at most a few English words.',
      'Return errors: at most 3 real mistakes of grammar or word choice in the transcript, most important first, each with original (the words copied exactly from the transcript), corrected (those words fixed) and explanation (one short Vietnamese sentence with diacritics). Never report pronunciation, punctuation, capital letters or a word speech recognition may have misheard. Return an empty list when there is no mistake.',
      'Return correctedSentence: the learner answer rewritten as correct, natural English with the same meaning. Keep numbers and times exactly as in the transcript. Never add facts the learner did not say. When a word looks misheard and a similar-sounding word appears in the task question, use the word from the question (for example "to" where the question says "tour"). Leave it empty when the answer needs no change or does not answer the task.',
    ].join(' '),
    prompt: JSON.stringify({
      taskType: task.taskType,
      guide: imageUrl
        ? DESCRIBE_ATTACHED_PICTURE_GUIDE
        : (TASK_GUIDE[task.taskType ?? ''] ?? TASK_GUIDE.RESPOND_TO_QUESTION),
      task: task.targetText,
      information: stimulus,
      learnerTranscript: transcript,
    }),
    responseSchema: imageUrl
      ? SPEAKING_PICTURE_CONTENT_SCHEMA
      : SPEAKING_CONTENT_SCHEMA,
    temperature: 0.1,
    // A picture call is slower; a second key after a timeout would outlast the job.
    timeoutMs: 20_000,
    failoverOnTimeout: !imageUrl,
  };
}

const hasVietnameseDiacritics = (text: string) =>
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
    text,
  );

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim();

/**
 * The model's rewrite of the answer, or undefined when it is empty, too long,
 * has no letters, or says the same words as the transcript (only punctuation
 * or case differ). A bad correction is dropped; it never fails the grade.
 */
function cleanCorrectedSentence(
  value: unknown,
  transcript: string | undefined,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > CORRECTED_SENTENCE_MAX_LENGTH) return undefined;
  if (!/[A-Za-z]/.test(text)) return undefined;
  if (transcript && wordsOf(text) === wordsOf(transcript)) return undefined;
  return text;
}

/**
 * The model's mistakes, keeping only those whose words the learner really said
 * (whole words) and whose fix changes something.
 */
function cleanErrors(value: unknown, transcript: string): ContentError[] {
  if (!Array.isArray(value)) return [];
  const said = ` ${wordsOf(transcript)} `;
  const kept: ContentError[] = [];
  for (const item of value as Array<Partial<ContentError> | null>) {
    const original = item?.original?.toString().trim() ?? '';
    const corrected = item?.corrected?.toString().trim() ?? '';
    const explanation = item?.explanation?.toString().trim() ?? '';
    const words = wordsOf(original);
    if (!words || !said.includes(` ${words} `)) continue;
    if (!corrected || corrected.length > CORRECTED_SENTENCE_MAX_LENGTH)
      continue;
    if (wordsOf(corrected) === words) continue;
    if (
      explanation.length > EXPLANATION_MAX_LENGTH ||
      !hasVietnameseDiacritics(explanation)
    )
      continue;
    kept.push({ original, corrected, explanation });
  }
  return kept.slice(0, MAX_ERRORS);
}

/**
 * The model's reply, checked; anything malformed is UNAVAILABLE, never a guess.
 * `transcript` (what speech recognition heard) lets a correction that only
 * repeats it be dropped.
 */
export function parseSpeakingContentGrade(
  text: string,
  transcript?: string,
): SpeakingContentGrade {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { status: 'UNAVAILABLE', reason: 'NOT_JSON' };
  }
  const claimed = data.taskRelevance as ContentRelevance;
  if (!CONTENT_RELEVANCE.includes(claimed))
    return { status: 'UNAVAILABLE', reason: 'RELEVANCE_MISSING' };
  // Only a picture grade carries mismatches; the code applies their limit.
  const mismatched =
    Array.isArray(data.mismatches) &&
    data.mismatches.some((m) => typeof m === 'string' && m.trim());
  const relevance = mismatched && claimed === 'ON_TASK' ? 'PARTIAL' : claimed;
  const raw = Number(data.contentScore);
  if (!Number.isFinite(raw) || raw < 0 || raw > 10)
    return { status: 'UNAVAILABLE', reason: 'SCORE_OUT_OF_RANGE' };
  const comment = typeof data.comment === 'string' ? data.comment.trim() : '';
  if (comment.length < 10 || !hasVietnameseDiacritics(comment))
    return { status: 'UNAVAILABLE', reason: 'COMMENT_MISSING' };
  const graded = Math.round(
    relevance === 'OFF_TOPIC'
      ? Math.min(raw, OFF_TOPIC_CONTENT_MAX)
      : mismatched
        ? Math.min(raw, PICTURE_MISMATCH_CONTENT_MAX)
        : raw,
  );
  const grammar = GRAMMAR_LEVELS.includes(data.grammar as GrammarLevel)
    ? (data.grammar as GrammarLevel)
    : undefined;
  // The code applies the limit; the model's own scoring is not trusted to.
  const grammarCapped =
    grammar === 'CLEAR_ERRORS' && graded > GRAMMAR_CLEAR_ERROR_CONTENT_MAX;
  const score = grammarCapped ? GRAMMAR_CLEAR_ERROR_CONTENT_MAX : graded;
  // An off-topic answer has no "correct version": the model would invent one.
  const correctedSentence =
    relevance === 'OFF_TOPIC'
      ? undefined
      : cleanCorrectedSentence(data.correctedSentence, transcript);
  const errors =
    relevance === 'OFF_TOPIC' ? [] : cleanErrors(data.errors, transcript ?? '');
  return {
    status: 'GRADED',
    relevance,
    score,
    comment,
    ...(grammar ? { grammar } : {}),
    ...(grammarCapped ? { grammarCapped } : {}),
    ...(correctedSentence ? { correctedSentence } : {}),
    ...(errors.length ? { errors } : {}),
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Total of a free answer: mean of the two, at most 3 when content is under 3. */
export function combineSpeakingScores(
  pronunciation: number,
  content: number,
): number {
  const mean = round1((pronunciation + content) / 2);
  return content < CONTENT_FLOOR ? Math.min(mean, CONTENT_FLOOR) : mean;
}

function clarityOf(score: number): string {
  return score >= 8
    ? 'Excellent'
    : score >= 6
      ? 'Good'
      : score >= 4
        ? 'Fair'
        : 'Poor';
}

/** Extra fields a free answer carries in aiFeedback. */
export type SpeakingContentFields = {
  pronunciationScore?: number;
  contentStatus?: 'GRADED' | 'UNAVAILABLE';
  contentScore?: number;
  contentRelevance?: ContentRelevance;
  contentComment?: string;
  contentGrammar?: GrammarLevel;
  correctedSentence?: string;
  contentErrors?: ContentError[];
  scoreVersion?: string;
};

/** The pronunciation side's praise when it found nothing: the comment says more. */
const FILLER_SUGGESTION = /^Phát âm và độ trôi chảy tốt\./;

/** The pronunciation-only feedback of a free answer with its content grade folded in. */
export function withContentGrade(
  feedback: PronunciationFeedback,
  grade: SpeakingContentGrade,
): PronunciationFeedback & SpeakingContentFields {
  const pronunciation = feedback.overallScore;
  if (grade.status === 'UNAVAILABLE')
    return {
      ...feedback,
      pronunciationScore: pronunciation,
      contentStatus: 'UNAVAILABLE',
      scoreVersion: 'v2-content',
      feedback: `${feedback.feedback} Lần này chưa chấm được nội dung câu trả lời, nên điểm chỉ tính phát âm.`,
    };
  const total = combineSpeakingScores(pronunciation, grade.score);
  const offTopic = grade.relevance === 'OFF_TOPIC';
  const suggestions = feedback.suggestions.filter(
    (s) => !FILLER_SUGGESTION.test(s),
  );
  return {
    ...feedback,
    overallScore: total,
    clarity: clarityOf(total),
    pronunciationScore: pronunciation,
    contentStatus: 'GRADED',
    contentScore: grade.score,
    contentRelevance: grade.relevance,
    contentComment: grade.comment,
    ...(grade.grammar ? { contentGrammar: grade.grammar } : {}),
    ...(grade.correctedSentence
      ? { correctedSentence: grade.correctedSentence }
      : {}),
    ...(grade.errors ? { contentErrors: grade.errors } : {}),
    scoreVersion: 'v2-content',
    feedback:
      `Điểm tổng ${total.toFixed(1)}/10 = trung bình Phát âm ${pronunciation.toFixed(1)} và Nội dung ${grade.score}/10` +
      (grade.score < CONTENT_FLOOR
        ? `, tối đa ${CONTENT_FLOOR} vì nội dung chưa trả lời đúng đề`
        : '') +
      (grade.grammarCapped
        ? `, nội dung tối đa ${GRAMMAR_CLEAR_ERROR_CONTENT_MAX} vì câu chính sai ngữ pháp`
        : '') +
      `. ${grade.comment}`,
    suggestions: offTopic
      ? [
          'Nghe lại câu hỏi và trả lời đúng điều được hỏi trước, rồi mới thêm ý.',
          ...suggestions,
        ]
      : suggestions,
  };
}

/** Grades the content of a free answer with an injected model call; never throws. */
export async function gradeFreeAnswerContent(
  generate: (
    request: ReturnType<typeof buildSpeakingContentRequest>,
  ) => Promise<{ text: string }>,
  task: SpeakingContentTask,
  feedback: PronunciationFeedback,
): Promise<PronunciationFeedback & SpeakingContentFields> {
  const transcript = (feedback.transcript ?? '').trim();
  if (feedback.isSilentOrNoSpeech || !transcript) return feedback;
  try {
    const { text } = await generate(
      buildSpeakingContentRequest(task, transcript),
    );
    return withContentGrade(
      feedback,
      parseSpeakingContentGrade(text, transcript),
    );
  } catch (error) {
    return withContentGrade(feedback, {
      status: 'UNAVAILABLE',
      reason: (error as { code?: string })?.code ?? 'PROVIDER_ERROR',
    });
  }
}
