/**
 * Daily quests (owner decision 2026-11-03): every day each learner gets three
 * quests drawn from this pool, fixed for the day and different the next day.
 * The pool is the source of truth for titles, targets and rewards; a
 * DailyQuest row only anchors UserQuestProgress (found by type, created when
 * missing). Pure: no Prisma, no I/O.
 *
 * Every quest counts only practice that is itself rewarded
 * (reward-eligibility.ts). One activity advances at most one speaking quest:
 * free speech counts for "Luyện Speaking", read-aloud and pronunciation drills
 * for "Thực hành phát âm".
 */
import { createHash } from 'node:crypto';

export type DailyQuestType =
  | 'DO_LISTENING'
  | 'DO_READING'
  | 'DO_WRITING'
  | 'DO_SPEAKING'
  | 'PRACTICE_SPEAKING'
  | 'PERFECT_QUIZ';

export type DailyQuestDefinition = {
  type: DailyQuestType;
  title: string;
  description: string;
  targetValue: number;
  rewardXP: number;
  rewardBanh: number;
};

export const DAILY_QUEST_POOL: readonly DailyQuestDefinition[] = [
  {
    type: 'DO_LISTENING',
    title: 'Luyện nghe 1 bài',
    description: 'Hoàn thành một bài luyện Nghe, đúng từ 50%',
    targetValue: 1,
    rewardXP: 20,
    rewardBanh: 8,
  },
  {
    type: 'DO_READING',
    title: 'Luyện đọc hiểu 1 bài',
    description:
      'Hoàn thành một bài Đọc hiểu, đúng từ 50% (bài Ngữ pháp không tính)',
    targetValue: 1,
    rewardXP: 20,
    rewardBanh: 8,
  },
  {
    type: 'DO_WRITING',
    title: 'Luyện viết 1 bài',
    description:
      'Hoàn thành một bài luyện Viết đạt từ 50%: chấm một tranh, hoặc chấm đủ mọi câu của bài email, dịch câu',
    targetValue: 1,
    rewardXP: 20,
    rewardBanh: 8,
  },
  {
    type: 'DO_SPEAKING',
    title: 'Luyện Speaking',
    description:
      'Nộp một bài nói tự do đạt từ 5/10: trả lời câu hỏi, tả tranh hoặc nêu ý kiến',
    targetValue: 1,
    rewardXP: 25,
    rewardBanh: 10,
  },
  {
    type: 'PRACTICE_SPEAKING',
    title: 'Thực hành phát âm',
    description:
      'Hoàn thành 3 bài đọc to hoặc luyện phát âm khác nhau, mỗi bài từ 5/10',
    targetValue: 3,
    rewardXP: 25,
    rewardBanh: 10,
  },
  {
    type: 'PERFECT_QUIZ',
    title: 'Làm đúng 100% một bài',
    description: 'Đạt điểm tuyệt đối ở một bài luyện Nghe hoặc Đọc hiểu',
    targetValue: 1,
    rewardXP: 30,
    rewardBanh: 12,
  },
];

export const DAILY_QUESTS_PER_DAY = 3;

const SPEAKING_QUESTS: readonly DailyQuestType[] = [
  'DO_SPEAKING',
  'PRACTICE_SPEAKING',
];

export function questDefinition(type: string): DailyQuestDefinition | null {
  return DAILY_QUEST_POOL.find((quest) => quest.type === type) ?? null;
}

/**
 * The learner's quests for one day: a stable shuffle seeded by user and day,
 * keeping at most one speaking quest (speaking grading allows 10 a day).
 */
export function questsForDay(
  userId: number,
  dateKey: string,
): DailyQuestDefinition[] {
  const ranked = [...DAILY_QUEST_POOL]
    .map((quest) => ({
      quest,
      rank: createHash('sha256')
        .update(`${userId}:${dateKey}:${quest.type}`)
        .digest('hex'),
    }))
    .sort((a, b) => a.rank.localeCompare(b.rank))
    .map((row) => row.quest);
  const picked: DailyQuestDefinition[] = [];
  for (const quest of ranked) {
    if (picked.length === DAILY_QUESTS_PER_DAY) break;
    if (
      SPEAKING_QUESTS.includes(quest.type) &&
      picked.some((other) => SPEAKING_QUESTS.includes(other.type))
    )
      continue;
    picked.push(quest);
  }
  return picked;
}

/**
 * A practice advances a quest only when it was really done (owner 2026-12-07):
 * at least this percent. A Listening quiz with every question skipped, or a
 * Speaking answer scored 0.1, used to finish a quest. XP, Bánh Mì and the
 * learning history are not affected, and nor is "Làm đúng 100%" (it needs
 * 100). The Frontend keeps the same number (lib/gamification/questThreshold.ts).
 */
export const QUEST_MIN_PERCENT = 50;

/** `percent` 0-100: Listening, Reading and Writing practice. */
export function meetsQuestThreshold(percent: number): boolean {
  return Number.isFinite(percent) && percent >= QUEST_MIN_PERCENT;
}

/**
 * Speaking `overallScore`: 0-10, or a percent in older rows (the same two
 * scales the reward code already tells apart by "greater than 10").
 */
export function speakingMeetsQuestThreshold(overallScore: number): boolean {
  if (!Number.isFinite(overallScore)) return false;
  return meetsQuestThreshold(
    overallScore > 10 ? overallScore : overallScore * 10,
  );
}

/** Quests a finished rewarded quiz advances; none when it was not really done. */
export function questTypesForQuiz(
  quizType: string | undefined,
  score: number,
): DailyQuestType[] {
  if (!meetsQuestThreshold(score)) return [];
  const types: DailyQuestType[] = [];
  if (quizType === 'LISTENING_PRACTICE') types.push('DO_LISTENING');
  if (quizType === 'BILINGUAL_READING') types.push('DO_READING');
  if (quizType === 'WRITING_EMAIL' || quizType === 'WRITING_PICTURE')
    types.push('DO_WRITING');
  if (
    score >= 100 &&
    (quizType === 'LISTENING_PRACTICE' || quizType === 'BILINGUAL_READING')
  )
    types.push('PERFECT_QUIZ');
  return types;
}

export const PRONUNCIATION_TASKS = ['READ_ALOUD', 'PRONUNCIATION_DRILL'];

/** The one speaking quest a rewarded speaking exercise advances. */
export function questTypeForSpeaking(
  taskType: string | null | undefined,
  overallScore: number,
): DailyQuestType | null {
  if (!taskType || !speakingMeetsQuestThreshold(overallScore)) return null;
  return PRONUNCIATION_TASKS.includes(taskType)
    ? 'PRACTICE_SPEAKING'
    : 'DO_SPEAKING';
}
