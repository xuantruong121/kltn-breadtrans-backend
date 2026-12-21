/**
 * Which practice a quest has already counted (owner 2026-12-07). The weekly
 * "Hoàn thành 10 bài luyện" counts 10 DIFFERENT exercises and the daily
 * "Thực hành phát âm" 3 different read-aloud exercises; doing one exercise
 * again does not add to either. A QuestCredit row is written first and only a
 * new row advances the quest (GamificationService.creditWeeklyExercise,
 * creditPronunciation). Pure: no Prisma, no I/O.
 */

export const WEEKLY_EXERCISE_CREDIT = 'WEEKLY_EXERCISE';
/** The week's "Đạt từ 80% ở 5 bài": a different exercise each time, scored 80 percent or more. */
export const WEEKLY_HIGH_SCORE_CREDIT = 'WEEKLY_HIGH_SCORE';
export const DAILY_PRONUNCIATION_CREDIT = 'DAILY_PRONUNCIATION';

/**
 * The exercise a quiz event stands for. A picture of "Viết câu theo tranh" is
 * its own exercise (picture-task-reward.logic.ts), so it carries its question;
 * every other quiz is one exercise as a whole.
 */
export function quizCreditScope(
  quizId: number,
  questionId?: number | null,
): string {
  return questionId ? `QUIZ:${quizId}:Q:${questionId}` : `QUIZ:${quizId}`;
}

export function speakingCreditScope(exerciseId: number): string {
  return `SPEAKING:${exerciseId}`;
}
