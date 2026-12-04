/**
 * Ranks practice items for one learner (F6). Deterministic and explainable:
 * every point of the score has a reason the learner can read. Pure: the
 * catalog and the learner state are loaded elsewhere.
 *
 *   fit       2 x how close the predicted success is to 70 % (ability model)
 *   level     own level 1, one above 0.5, one below 0.3, two or more
 *             below -1 ("Ôn nền tảng"): kept so a learner whose own level
 *             is all plan-locked still has open practice
 *   track     0.6 when the item is tagged with the learner's career track
 *   goal      0.4 when the skill serves the learner's goal
 *   focus     0.5 when the item trains the weakest diagnostic criterion
 *   weakness  0.6 for the skill with the lowest ability
 *   novelty   0.5 when never attempted
 *   review    0.6 when the best score is under 60 % and two days have passed
 *   mastered  -1.5 when the best score is 80 % or more
 *   saved     0.3 when the learner saved it
 *
 * Items above the learner's unlocked level are LOCKED_LEVEL and items needing
 * a plan the learner lacks are LOCKED_PLAN. They are returned with the
 * reason, after every open item, and never silently opened.
 */
import type {
  LearningContentType,
  LearningGoal,
  PracticeLevel,
  PracticeSkill,
} from '@prisma/client';

import { GENERAL_TRACK } from '../learning-track/learning-track.logic';
import { fitScore, successProbability } from './ability.logic';
import { focusOf, type WeakFocus } from './weak-focus.logic';
import { UNPLACED_UNLOCKED } from './progression.logic';
import {
  ABILITY_SEED,
  levelIndex,
  PRACTICE_LEVEL_LABEL,
  PRACTICE_SKILLS,
} from './placement.logic';

export const SKILL_LABEL: Record<PracticeSkill, string> = {
  LISTENING: 'Nghe',
  READING: 'Đọc',
  SPEAKING: 'Nói',
  WRITING: 'Viết',
};

export type Candidate = {
  type: LearningContentType;
  id: number;
  skill: PracticeSkill;
  level: PracticeLevel;
  title: string;
  route: string;
  difficulty: number;
  /** Track codes the item is tagged with. */
  tracks: string[];
  /** Speaking task types or the writing quiz type of the item. */
  kinds: string[];
  /** True when the item needs a plan the learner does not have. */
  planLocked: boolean;
  /** Lowest plan that opens this item. */
  requiredPlan: 'FREE' | 'PLUS' | 'PRO';
  /** Minutes one attempt usually takes. */
  minutes: number;
};

export type SkillState = {
  level: PracticeLevel;
  unlockedLevel: PracticeLevel;
  ability: number;
};

export type HistoryEntry = {
  bestScore: number | null;
  lastAt: Date;
  attempts: number;
};

export type LearnerState = {
  /** Track code the learner chose (GENERAL before onboarding). */
  track: string;
  /** Its name as admins set it, for the reason text. */
  trackName: string;
  goal: LearningGoal;
  /** Missing skill = not placed yet: practised as BASIC, no level lock. */
  skills: Partial<Record<PracticeSkill, SkillState>>;
  history: Map<string, HistoryEntry>;
  saved: Set<string>;
  weakFocus: WeakFocus[];
  now: Date;
};

export type RecommendationStatus = 'OPEN' | 'LOCKED_LEVEL' | 'LOCKED_PLAN';

export type Recommendation = {
  candidate: Candidate;
  status: RecommendationStatus;
  score: number;
  predictedSuccess: number;
  reasons: string[];
};

/** Points shared with the grammar ranking (grammar-recommendation.logic). */
export const POINTS = { novelty: 0.5, review: 0.6, mastered: -1.5 } as const;
/** A best score under this is not passed yet; from MASTERED_FROM it is done. */
export const FAILED_BELOW = 60;
export const MASTERED_FROM = 80;

/** Points and reason of an item's level against the learner's own. */
export function levelPoints(
  item: PracticeLevel,
  own: PracticeLevel,
): { points: number; reason: string | null } {
  const gap = levelIndex(item) - levelIndex(own);
  if (gap === 0)
    return {
      points: 1,
      reason: `Vừa sức mức ${PRACTICE_LEVEL_LABEL[own]} của bạn`,
    };
  if (gap === 1)
    return {
      points: 0.5,
      reason: `Thử thách mức ${PRACTICE_LEVEL_LABEL[item]}`,
    };
  if (gap === -1) return { points: 0.3, reason: null };
  if (gap < -1) return { points: -1, reason: 'Ôn nền tảng' };
  return { points: 0, reason: null };
}

/** Failed, and at least two days since the last try: time to try again. */
export function reviewDue(
  best: number | null,
  lastAt: Date | null,
  now: Date,
): boolean {
  return (
    best !== null &&
    best < FAILED_BELOW &&
    lastAt !== null &&
    now.getTime() - lastAt.getTime() >= 2 * DAY
  );
}

export const contentKey = (c: { type: LearningContentType; id: number }) =>
  `${c.type}:${c.id}`;

const DAY = 24 * 60 * 60 * 1000;
const UNPLACED: SkillState = {
  level: UNPLACED_UNLOCKED,
  unlockedLevel: UNPLACED_UNLOCKED,
  ability: ABILITY_SEED[UNPLACED_UNLOCKED],
};
/** Skills that serve each goal. GENERAL favours none. */
export const GOAL_SKILLS: Record<LearningGoal, PracticeSkill[]> = {
  GENERAL: [],
  TOEIC_SCORE: ['LISTENING', 'READING'],
  WORK_COMMUNICATION: ['SPEAKING', 'LISTENING'],
  STUDY: ['READING', 'WRITING'],
  TRAVEL: ['LISTENING', 'SPEAKING'],
};
const GOAL_LABEL: Record<LearningGoal, string> = {
  GENERAL: 'Tiếng Anh tổng quát',
  TOEIC_SCORE: 'Luyện TOEIC',
  WORK_COMMUNICATION: 'Giao tiếp công việc',
  STUDY: 'Học tập',
  TRAVEL: 'Du lịch',
};

/** A skill is "weakest" only when clearly below the others. */
const WEAKNESS_MARGIN = 0.2;

/**
 * The placed skill whose ability is at least WEAKNESS_MARGIN below every
 * other placed skill; null when skills are level (e.g. a self-chosen level)
 * or fewer than two are placed.
 */
export function weakestSkill(
  learner: Pick<LearnerState, 'skills'>,
): PracticeSkill | null {
  const placed = PRACTICE_SKILLS.filter((s) => learner.skills[s]).sort(
    (a, b) => learner.skills[a]!.ability - learner.skills[b]!.ability,
  );
  if (placed.length < 2) return null;
  const [low, next] = placed;
  return learner.skills[next]!.ability - learner.skills[low]!.ability >=
    WEAKNESS_MARGIN
    ? low
    : null;
}

export function scoreCandidate(
  c: Candidate,
  learner: LearnerState,
  weakest: PracticeSkill | null,
): Recommendation | null {
  const skill = learner.skills[c.skill] ?? UNPLACED;
  const history = learner.history.get(contentKey(c));
  const best = history?.bestScore ?? null;
  const due = reviewDue(best, history?.lastAt ?? null, learner.now);

  const reasons: string[] = [];
  const p = successProbability(skill.ability, c.difficulty);
  const level = levelPoints(c.level, skill.level);
  let score = 2 * fitScore(p) + level.points;
  if (level.reason) reasons.push(level.reason);
  if (learner.track !== GENERAL_TRACK && c.tracks.includes(learner.track)) {
    score += 0.6;
    reasons.push(`Chủ đề ${learner.trackName}`);
  }
  const focus = focusOf(c, learner.weakFocus);
  if (focus) {
    score += 0.5;
    reasons.push(`Đúng điểm cần cải thiện: ${focus.label}`);
  }
  if (GOAL_SKILLS[learner.goal].includes(c.skill)) {
    score += 0.4;
    reasons.push(`Hợp mục tiêu: ${GOAL_LABEL[learner.goal]}`);
  }
  if (weakest === c.skill) {
    score += 0.6;
    reasons.push(`Kỹ năng cần cải thiện: ${SKILL_LABEL[c.skill]}`);
  }
  if (!history) score += POINTS.novelty;
  if (due) {
    score += POINTS.review;
    reasons.push('Ôn lại bài chưa đạt');
  }
  if (best !== null && best >= MASTERED_FROM) score += POINTS.mastered;
  if (learner.saved.has(contentKey(c))) score += 0.3;

  const status: RecommendationStatus =
    levelIndex(c.level) > levelIndex(skill.unlockedLevel)
      ? 'LOCKED_LEVEL'
      : c.planLocked
        ? 'LOCKED_PLAN'
        : 'OPEN';
  if (status === 'LOCKED_LEVEL')
    reasons.push(`Cần mở khóa mức ${PRACTICE_LEVEL_LABEL[c.level]}`);
  if (status === 'LOCKED_PLAN') reasons.push('Cần gói Plus hoặc Pro');
  return {
    candidate: c,
    status,
    score: Math.round(score * 1000) / 1000,
    predictedSuccess: Math.round(p * 100) / 100,
    reasons,
  };
}

/**
 * Ranked recommendations. Open items first; within a status, higher score.
 * Without a skill filter, each further pick from an already-picked skill
 * loses 0.5 points, so the list mixes skills.
 */
export function recommend(
  candidates: Candidate[],
  learner: LearnerState,
  options: { limit: number; skill?: PracticeSkill; includeLocked?: boolean },
): Recommendation[] {
  const weakest = weakestSkill(learner);
  const pool = candidates
    .filter((c) => !options.skill || c.skill === options.skill)
    .map((c) => scoreCandidate(c, learner, weakest))
    .filter((r): r is Recommendation => r !== null)
    .filter((r) => options.includeLocked || r.status === 'OPEN');
  const rank = (r: Recommendation) => (r.status === 'OPEN' ? 0 : 1);
  const picked: Recommendation[] = [];
  const perSkill = new Map<PracticeSkill, number>();
  while (picked.length < options.limit && pool.length) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    pool.forEach((r, i) => {
      const repeat = options.skill ? 0 : (perSkill.get(r.candidate.skill) ?? 0);
      const value = r.score - 0.5 * repeat - 100 * rank(r);
      const tie =
        value === bestValue &&
        contentKey(r.candidate) < contentKey(pool[bestIndex].candidate);
      if (value > bestValue || tie) {
        bestValue = value;
        bestIndex = i;
      }
    });
    const [r] = pool.splice(bestIndex, 1);
    picked.push(r);
    perSkill.set(r.candidate.skill, (perSkill.get(r.candidate.skill) ?? 0) + 1);
  }
  return picked;
}

/**
 * Open items beyond the daily frame, so the learner can pick something else.
 * `taken`: content keys already shown (the frame's picks, today's items).
 * The daily list is the four-skill frame of today-frame.logic (2026-11-26);
 * it no longer fills the learner's minutes per day.
 */
export function moreChoices(
  ranked: Recommendation[],
  taken: ReadonlySet<string>,
  max: number,
): Recommendation[] {
  return ranked
    .filter((r) => r.status === 'OPEN' && !taken.has(contentKey(r.candidate)))
    .slice(0, max);
}
