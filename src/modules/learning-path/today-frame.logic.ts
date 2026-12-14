import type { LearningContentType, PracticeSkill } from '@prisma/client';
import { PRACTICE_SKILLS } from './placement.logic';
import { contentKey, type Recommendation } from './recommendation.logic';

/**
 * "Bài luyện hôm nay" as a daily frame (thesis supervisor 2026-11-26): one
 * item for each of the four skills, whatever the learner's minutes per day
 * (owner: always four). A skill practised today keeps its slot as done
 * instead of being replaced, and when one skill is clearly over-practised
 * today while another has not been touched, the learner is asked to switch.
 * Pure: the service reads today's rows and the picks.
 */

/** 20 minutes of one skill today, or 3 items, is a lot for one day. */
export const OVER_SECONDS = 20 * 60;
export const OVER_ITEMS = 3;
/** Under 5 minutes and no item: the skill has not been practised today. */
export const UNTOUCHED_SECONDS = 5 * 60;

/** One graded standalone attempt today (LearnerProgressEvent). */
export type TodayEvent = {
  skill: PracticeSkill;
  contentType: LearningContentType;
  /** A quiz id, or a speaking exercise id. */
  contentId: number;
  scorePercent: number;
  createdAt: Date;
};

export type SkillDay = {
  seconds: number;
  /** Distinct items attempted today; a speaking set counts once. */
  items: number;
  /** The item attempted last today and its latest score. */
  last: { key: string; scorePercent: number } | null;
};

/** The catalog key of the item an attempt belongs to. */
export function eventKey(
  e: Pick<TodayEvent, 'contentType' | 'contentId'>,
  setKeyOfExercise: Map<number, number>,
): string {
  if (e.contentType === 'SPEAKING_SET') {
    return contentKey({
      type: 'SPEAKING_SET',
      id: setKeyOfExercise.get(e.contentId) ?? e.contentId,
    });
  }
  return contentKey({ type: e.contentType, id: e.contentId });
}

/** A multi-part exercise the learner has started and not finished. */
export type PartialItem = { key: string; answered: number; total: number };

/**
 * How far a speaking set is, counted as its catalog card does (any scored
 * recording of a question), and the set's score once every question is in:
 * the mean of each question's latest recording. Rows are oldest first.
 */
export function setProgress(
  exerciseIds: number[],
  recordings: { exerciseId: number; overallScore: number | null }[],
) {
  const latest = new Map<number, number | null>();
  for (const r of recordings) latest.set(r.exerciseId, r.overallScore);
  const scores = exerciseIds.flatMap((id) => {
    const score = latest.get(id);
    return score === null || score === undefined ? [] : [score];
  });
  const nextId = exerciseIds.find((id) => !latest.has(id)) ?? null;
  return {
    answered: exerciseIds.filter((id) => latest.has(id)).length,
    total: exerciseIds.length,
    nextId,
    percent:
      nextId === null && scores.length > 0
        ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10)
        : null,
  };
}

/**
 * What the learner got on the item a done slot shows, in the terms of its
 * result page (owner 2026-12-14: one "điểm %" for both right answers and AI
 * marks read as the same thing).
 */
export type TodayResult =
  /** Listening, Reading: right answers out of all questions. */
  | { kind: 'CORRECT'; correct: number; total: number }
  /** One AI marked task, on its own scale. */
  | { kind: 'AI'; score: number; max: number }
  /** Several AI marked tasks: their average out of 10. */
  | { kind: 'AVERAGE'; tasks: number; score: number };

export function quizResult(
  results: { isCorrect: boolean | null }[],
): TodayResult | null {
  if (results.length === 0) return null;
  return {
    kind: 'CORRECT',
    correct: results.filter((r) => r.isCorrect).length,
    total: results.length,
  };
}

/** An exercise's percent, over `tasks` AI marked tasks, shown out of 10. */
export function markedResult(
  tasks: number,
  percent: number | null,
): TodayResult | null {
  if (percent === null) return null;
  return tasks > 1
    ? { kind: 'AVERAGE', tasks, score: percent / 10 }
    : { kind: 'AI', score: percent / 10, max: 10 };
}

/**
 * Today's practice per skill, from today's attempts and study time. An
 * exercise still half done (`open`) is not an item practised; `scores` gives
 * an exercise's own score in place of its last attempt's.
 */
export function skillDays(
  events: TodayEvent[],
  time: { skill: string; seconds: number }[],
  setKeyOfExercise: Map<number, number>,
  {
    open = new Set<string>(),
    scores = new Map<string, number>(),
  }: { open?: Set<string>; scores?: Map<string, number> } = {},
): Record<PracticeSkill, SkillDay> {
  const out = Object.fromEntries(
    PRACTICE_SKILLS.map((s) => [s, { seconds: 0, items: 0, last: null }]),
  ) as Record<PracticeSkill, SkillDay>;
  for (const row of time) {
    const day = out[row.skill as PracticeSkill];
    if (day && row.seconds > 0) day.seconds += row.seconds;
  }
  const keys = new Map<PracticeSkill, Set<string>>();
  const ordered = [...events].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  for (const e of ordered) {
    const day = out[e.skill];
    if (!day) continue;
    const key = eventKey(e, setKeyOfExercise);
    if (open.has(key)) continue;
    const seen = keys.get(e.skill) ?? new Set<string>();
    seen.add(key);
    keys.set(e.skill, seen);
    day.items = seen.size;
    day.last = { key, scorePercent: scores.get(key) ?? e.scorePercent };
  }
  return out;
}

export type FrameSlot = {
  skill: PracticeSkill;
  /** TODO: still to do today; DONE: practised today; EMPTY: no item at all. */
  state: 'TODO' | 'DONE' | 'EMPTY';
  /** The suggested item (open, or the best locked one); null when EMPTY or DONE. */
  pick: Recommendation | null;
  /** Today's last item of the skill, when DONE. */
  doneKey: string | null;
  done: { items: number; scorePercent: number | null } | null;
  /** The exercise left half way; its slot stays TODO, with no pick. */
  doing: PartialItem | null;
  /** Suggested by the balance nudge. */
  nudged: boolean;
};

export type Balance = {
  /** The skill practised a lot today. */
  skill: PracticeSkill;
  minutes: number;
  items: number;
  /** Skills not practised yet today that have an open item. */
  suggest: PracticeSkill[];
};

export function dailyFrame(
  picks: Partial<Record<PracticeSkill, Recommendation>>,
  days: Record<PracticeSkill, SkillDay>,
  doing: Partial<Record<PracticeSkill, PartialItem>> = {},
): { slots: FrameSlot[]; balance: Balance | null } {
  const slots: FrameSlot[] = PRACTICE_SKILLS.map((skill) => {
    const day = days[skill];
    if (day.items > 0) {
      return {
        skill,
        state: 'DONE',
        pick: null,
        doneKey: day.last?.key ?? null,
        done: {
          items: day.items,
          scorePercent: day.last?.scorePercent ?? null,
        },
        doing: null,
        nudged: false,
      };
    }
    const half = doing[skill] ?? null;
    const pick = half ? null : (picks[skill] ?? null);
    return {
      skill,
      state: half || pick ? 'TODO' : 'EMPTY',
      pick,
      doneKey: null,
      done: null,
      doing: half,
      nudged: false,
    };
  });

  const over = PRACTICE_SKILLS.filter(
    (s) => days[s].seconds >= OVER_SECONDS || days[s].items >= OVER_ITEMS,
  ).sort(
    (a, b) =>
      days[b].seconds - days[a].seconds || days[b].items - days[a].items,
  )[0];
  const untouched = slots.filter(
    (slot) =>
      slot.skill !== over &&
      slot.state === 'TODO' &&
      slot.pick?.status === 'OPEN' &&
      days[slot.skill].seconds < UNTOUCHED_SECONDS,
  );
  if (!over || untouched.length === 0) return { slots, balance: null };

  for (const slot of untouched) slot.nudged = true;
  return {
    slots,
    balance: {
      skill: over,
      minutes: Math.round(days[over].seconds / 60),
      items: days[over].items,
      suggest: untouched.map((slot) => slot.skill),
    },
  };
}
