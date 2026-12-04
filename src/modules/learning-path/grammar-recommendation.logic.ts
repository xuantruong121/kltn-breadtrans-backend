/**
 * Ranks grammar topics for one learner (owner 2026-12-04). The same points as
 * the practice ranking, but only the four the stored data can answer: level,
 * never tried, failed and due again, already mastered. Pure.
 */
import type { PracticeLevel } from '@prisma/client';

import {
  levelPoints,
  MASTERED_FROM,
  POINTS,
  reviewDue,
} from './recommendation.logic';

export const GRAMMAR_SHOWN = 4;

export type GrammarCandidate = {
  id: number;
  title: string;
  level: PracticeLevel;
  order: number;
  /** Best score in percent; null when never tried. */
  best: number | null;
  lastAt: Date | null;
};

export type GrammarRecommendation = {
  id: number;
  title: string;
  level: PracticeLevel;
  score: number;
  reasons: string[];
};

/** Each topic with the best score and the last try of the learner's attempts. */
export function withAttempts(
  topics: Pick<GrammarCandidate, 'id' | 'title' | 'level' | 'order'>[],
  attempts: { topicId: number; score: number; createdAt: Date }[],
): GrammarCandidate[] {
  return topics.map((t) => {
    const mine = attempts.filter((a) => a.topicId === t.id);
    return {
      ...t,
      best: mine.length ? Math.max(...mine.map((a) => a.score)) : null,
      lastAt: mine.length
        ? new Date(Math.max(...mine.map((a) => a.createdAt.getTime())))
        : null,
    };
  });
}

export function rankGrammar(
  topics: GrammarCandidate[],
  own: PracticeLevel,
  now: Date,
  limit = GRAMMAR_SHOWN,
): GrammarRecommendation[] {
  return topics
    .map((t) => {
      const level = levelPoints(t.level, own);
      const reasons = level.reason ? [level.reason] : [];
      let score = level.points;
      if (t.best === null) score += POINTS.novelty;
      if (reviewDue(t.best, t.lastAt, now)) {
        score += POINTS.review;
        reasons.push('Ôn lại bài chưa đạt');
      }
      if (t.best !== null && t.best >= MASTERED_FROM) score += POINTS.mastered;
      return {
        topic: t,
        score: Math.round(score * 1000) / 1000,
        reasons,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.topic.order - b.topic.order ||
        a.topic.id - b.topic.id,
    )
    .slice(0, limit)
    .map(({ topic, score, reasons }) => ({
      id: topic.id,
      title: topic.title,
      level: topic.level,
      score,
      reasons,
    }));
}
