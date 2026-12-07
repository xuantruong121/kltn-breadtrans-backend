import type { PracticeSkill } from '@prisma/client';

import { PRONUNCIATION_TASKS } from '../gamification/daily-quest-catalog';
import { contentKey, type Recommendation } from './recommendation.logic';

/**
 * Where a daily-quest button should open: one real exercise picked by the
 * recommender (level fit, track, goal, weak focus, novelty, review), of the
 * kind the quest counts. Pure: the service loads the ranked items and today's
 * attempts.
 *
 *   DO_LISTENING / DO_READING   a Listening or Reading quiz
 *   DO_WRITING                  a picture first (one graded picture counts;
 *                               an email or sentence task counts only when
 *                               every task is graded), else any Writing quiz
 *   PERFECT_QUIZ                the Listening or Reading quiz most likely to
 *                               be answered right
 *   COMPLETE_QUIZ               any Listening, Reading or Writing quiz
 *   DO_SPEAKING                 a free-speech exercise of a set
 *   PRACTICE_SPEAKING           a read-aloud or drill of a set
 *
 * A Speaking set opens at its first exercise the quest counts that was not
 * done today (the quest wants different exercises, so repeating one adds
 * nothing); a set done today is skipped. Locked items never come back, so a
 * quest button never opens the plans page.
 */
export type QuestTarget = {
  route: string;
  title: string;
  skill: PracticeSkill;
};

export type SetMember = { id: number; taskType: string | null };

export const QUEST_TARGET_TYPES = [
  'DO_LISTENING',
  'DO_READING',
  'DO_WRITING',
  'PERFECT_QUIZ',
  'COMPLETE_QUIZ',
  'DO_SPEAKING',
  'PRACTICE_SPEAKING',
] as const;
export type QuestTargetType = (typeof QUEST_TARGET_TYPES)[number];

const QUIZ_SKILLS: Record<string, PracticeSkill[]> = {
  DO_LISTENING: ['LISTENING'],
  DO_READING: ['READING'],
  DO_WRITING: ['WRITING'],
  PERFECT_QUIZ: ['LISTENING', 'READING'],
  COMPLETE_QUIZ: ['LISTENING', 'READING', 'WRITING'],
};

const isPronunciation = (taskType: string | null) =>
  taskType !== null && PRONUNCIATION_TASKS.includes(taskType);

/** Does a Speaking exercise of this task type advance the quest? */
export function speakingTaskCounts(
  questType: QuestTargetType,
  taskType: string | null,
): boolean {
  if (taskType === null) return false;
  return questType === 'PRACTICE_SPEAKING'
    ? isPronunciation(taskType)
    : !isPronunciation(taskType);
}

export function questTargetFor(
  questType: string,
  ranked: readonly Recommendation[],
  today: {
    /** contentKey of every quiz attempted today. */
    doneKeys: ReadonlySet<string>;
    /** Speaking exercise ids attempted today. */
    doneExerciseIds: ReadonlySet<number>;
  },
  setMembers: ReadonlyMap<number, readonly SetMember[]>,
): QuestTarget | null {
  const open = ranked
    .filter((r) => r.status === 'OPEN')
    .sort((a, b) => b.score - a.score);
  const asTarget = (r: Recommendation, route = r.candidate.route) => ({
    route,
    title: r.candidate.title,
    skill: r.candidate.skill,
  });

  if (questType === 'DO_SPEAKING' || questType === 'PRACTICE_SPEAKING') {
    for (const r of open) {
      if (r.candidate.skill !== 'SPEAKING') continue;
      const member = (setMembers.get(r.candidate.id) ?? []).find(
        (m) =>
          speakingTaskCounts(questType, m.taskType) &&
          !today.doneExerciseIds.has(m.id),
      );
      if (!member) continue;
      return asTarget(
        r,
        r.candidate.route.replace(/^\/speaking\/\d+/, `/speaking/${member.id}`),
      );
    }
    return null;
  }

  const skills = QUIZ_SKILLS[questType];
  if (!skills) return null;
  const pool = open.filter(
    (r) =>
      r.candidate.type === 'QUIZ' &&
      skills.includes(r.candidate.skill) &&
      !today.doneKeys.has(contentKey(r.candidate)),
  );
  if (questType === 'DO_WRITING') {
    const picture = pool.find((r) =>
      r.candidate.kinds.includes('WRITING_PICTURE'),
    );
    return picture ? asTarget(picture) : pool[0] ? asTarget(pool[0]) : null;
  }
  if (questType === 'PERFECT_QUIZ') {
    let best: Recommendation | null = null;
    for (const r of pool)
      if (!best || r.predictedSuccess > best.predictedSuccess) best = r;
    return best ? asTarget(best) : null;
  }
  return pool[0] ? asTarget(pool[0]) : null;
}
