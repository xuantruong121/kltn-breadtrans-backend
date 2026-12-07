/**
 * Weekly quests (owner decision 2026-12-04): the same two every week for
 * everyone, 30 Bánh Mì each. A week is Monday 00:01 to Monday 00:01, Vietnam
 * time. Progress is kept in UserQuestProgress under the week key. Pure: no
 * Prisma, no I/O.
 */
import {
  BUSINESS_ROLLOVER_DELAY_MS,
  getBusinessDayStart,
  getBusinessWeekKey,
  getBusinessWeekStart,
  getLearnerDayKey,
} from '../../common/time/business-time.util';
import { ARENA_XP_REASON } from '../events/arena-questions.logic';

/** PointHistory reasons of rewarded four-skill practice. */
export const QUIZ_XP_REASON = 'Hoàn thành bài thi (Quiz)';
export const SPEAKING_XP_REASON = 'Hoàn thành bài luyện nói';

/**
 * XP rows that make a study day (owner 2026-12-05): four-skill practice and
 * the vocabulary arena. Flashcard words and quest rewards do not.
 */
export const STUDY_DAY_REASONS = [
  { reason: QUIZ_XP_REASON },
  { reason: { startsWith: SPEAKING_XP_REASON } },
  { reason: ARENA_XP_REASON },
];

export type WeeklyQuestType = 'WEEKLY_STUDY_DAYS' | 'WEEKLY_EXERCISES';

export const WEEKLY_QUESTS = [
  {
    type: 'WEEKLY_STUDY_DAYS' as WeeklyQuestType,
    title: 'Học đủ 5 ngày trong tuần',
    description: 'Tính ngày có luyện 4 kỹ năng hoặc đấu từ vựng',
    targetValue: 5,
    rewardXP: 0,
    rewardBanh: 30,
  },
  {
    type: 'WEEKLY_EXERCISES' as WeeklyQuestType,
    title: 'Hoàn thành 10 bài luyện',
    description: 'Mười bài khác nhau trong tuần, mỗi bài đạt từ 50%',
    targetValue: 10,
    rewardXP: 0,
    rewardBanh: 30,
  },
] as const;

/** The week of a learner day (YYYY-MM-DD): its key and its two edges. */
export function learnerWeek(dayKey: string) {
  const day = getBusinessDayStart(dayKey);
  const start = new Date(
    getBusinessWeekStart(day).getTime() + BUSINESS_ROLLOVER_DELAY_MS,
  );
  return {
    key: getBusinessWeekKey(day),
    start,
    end: new Date(start.getTime() + 7 * 86_400_000),
  };
}

/** How many different learner days these moments fall on. */
export function studyDayCount(moments: readonly Date[]): number {
  return new Set(moments.map((moment) => getLearnerDayKey(moment))).size;
}
