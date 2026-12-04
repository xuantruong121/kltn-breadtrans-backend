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

export type WeeklyQuestType = 'WEEKLY_STUDY_DAYS' | 'WEEKLY_EXERCISES';

export const WEEKLY_QUESTS = [
  {
    type: 'WEEKLY_STUDY_DAYS' as WeeklyQuestType,
    title: 'Học đủ 5 ngày trong tuần',
    description: 'Một ngày được tính khi bạn nhận XP',
    targetValue: 5,
    rewardXP: 0,
    rewardBanh: 30,
  },
  {
    type: 'WEEKLY_EXERCISES' as WeeklyQuestType,
    title: 'Hoàn thành 10 bài luyện',
    description: 'Bài luyện Nghe, Nói, Đọc, Viết có thưởng',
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
