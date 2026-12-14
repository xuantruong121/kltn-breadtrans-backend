import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  LearningContentType,
  PracticeLevel,
  PracticeSkill,
} from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { FOUR_SKILL_SCORING_VERSION } from '../diagnostic/diagnostic-four-skill';
import { refreshFourSkillResult } from '../diagnostic/diagnostic-four-skill.store';
import { SubscriptionService } from '../subscription/subscription.service';
import { UpdateLearnerProfileDto } from './dto/learner-profile.dto';
import { foundationPlan } from './foundation.logic';
import { rankGrammar, withAttempts } from './grammar-recommendation.logic';
import { buildLevelRoadmap } from './level-roadmap.logic';
import { progressReport } from './progress-report.logic';
import {
  estimateNextLevels,
  itemsToNextLevel,
  nextLevelLabel,
  skillWeights,
  weekStart,
  weeklyTargets,
} from './week.logic';
import {
  loadCandidates,
  loadLearnerState,
  type Catalog,
} from './learning-path.catalog';
import {
  GOAL_SKILLS,
  contentKey,
  moreChoices,
  recommend,
  scoreCandidate,
  weakestSkill,
  type Recommendation,
} from './recommendation.logic';
import {
  dailyFrame,
  markedResult,
  quizResult,
  eventKey,
  setProgress,
  skillDays,
  type PartialItem,
  type TodayEvent,
  type TodayResult,
} from './today-frame.logic';
import { PICTURE_SENTENCE } from '../writing/practice-writing-grading';
import { loadWritingExerciseProgress } from '../writing/writing-exercise-progress';
import {
  QUEST_TARGET_TYPES,
  questTargetFor,
  type QuestTarget,
} from './quest-target.logic';
import {
  getLearnerDayKey,
  getLearnerDayStart,
} from '../../common/time/business-time.util';
import {
  PRACTICE_LEVEL_LABEL,
  PRACTICE_SKILLS,
  levelIndex,
  learnerLevelOf,
} from './placement.logic';
import { applySelfLevel } from './placement.store';
import {
  PROGRESS_AVERAGE,
  levelProgress,
  nextLevel,
} from './progression.logic';
import { LevelAccessService } from './level-access.service';
import {
  GENERAL_TRACK,
  unavailableTracks,
} from '../learning-track/learning-track.logic';

/** Extra open items offered beside the daily plan. */
const MORE_CHOICES = 12;
/** Open items per skill the quest buttons choose from (some are filtered out). */
const QUEST_TARGET_POOL = 40;
/** Vocabulary and grammar items offered beside the daily plan. */
const FOUNDATION_ITEMS = 6;

@Injectable()
export class LearningPathService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionService,
    private readonly levelAccess: LevelAccessService,
  ) {}

  private async context(userId: number) {
    const planCode = await this.subscriptions.effectivePlanCode(userId);
    const catalog = await loadCandidates(this.prisma, planCode);
    const learner = await loadLearnerState(
      this.prisma,
      userId,
      catalog.setKeyOfExercise,
    );
    // The same open level access uses (empty levels passed over).
    const unlocked = await this.levelAccess.unlockedLevels(userId);
    for (const skill of PRACTICE_SKILLS) {
      const state = learner.skills[skill];
      if (state) state.unlockedLevel = unlocked[skill];
    }
    return { catalog, learner };
  }

  private view(r: Recommendation, saved: Set<string>) {
    const c = r.candidate;
    return {
      contentType: c.type,
      contentId: c.id,
      skill: c.skill,
      level: c.level,
      levelLabel: PRACTICE_LEVEL_LABEL[c.level],
      title: c.title,
      route: c.route,
      /** Speaking task types or quiz type, e.g. READ_ALOUD, WRITING_EMAIL. */
      kinds: c.kinds,
      minutes: c.minutes,
      status: r.status,
      requiredPlan: c.requiredPlan,
      planLocked: c.planLocked,
      reasons: r.reasons,
      predictedSuccess: r.predictedSuccess,
      saved: saved.has(contentKey(c)),
    };
  }

  /**
   * "Bài luyện hôm nay": a frame of four items, one per skill (thesis
   * supervisor 2026-11-26). A skill practised today keeps its slot as done;
   * when one skill was practised a lot today, the untouched ones are
   * suggested. Also other open items to choose from.
   */
  async today(userId: number, now = new Date()) {
    const { catalog, learner } = await this.context(userId);
    const dayKey = getLearnerDayKey(now);
    const [events, time] = await Promise.all([
      this.prisma.learnerProgressEvent.findMany({
        where: { userId, createdAt: { gte: getLearnerDayStart(now) } },
        select: {
          skill: true,
          contentType: true,
          contentId: true,
          scorePercent: true,
          createdAt: true,
        },
      }),
      this.prisma.studyTime.findMany({
        where: { userId, dayKey },
        select: { skill: true, seconds: true },
      }),
    ]);
    const half = await this.halfDone(userId, catalog, events, now);
    const days = skillDays(events, time, catalog.setKeyOfExercise, half);
    const picks: Partial<Record<PracticeSkill, Recommendation>> = {};
    for (const skill of PRACTICE_SKILLS) {
      const [first] = recommend(catalog.candidates, learner, {
        limit: 1,
        skill,
        includeLocked: true,
      });
      if (first) picks[skill] = first;
    }
    const { slots, balance } = dailyFrame(picks, days, half.doing);

    const byKey = new Map(catalog.candidates.map((c) => [contentKey(c), c]));
    const weakest = weakestSkill(learner);
    const doneView = (key: string | null) => {
      const candidate = key ? byKey.get(key) : undefined;
      if (!candidate) return null;
      const r = scoreCandidate(candidate, learner, weakest) ?? {
        candidate,
        status: 'OPEN' as const,
        score: 0,
        predictedSuccess: 0,
        reasons: [],
      };
      return this.view(r, learner.saved);
    };
    // "Bài khác" never repeats the frame's picks or what was done today.
    const taken = new Set<string>([
      ...Object.values(picks).map((r) => contentKey(r.candidate)),
      ...events.map((e) => eventKey(e, catalog.setKeyOfExercise)),
      ...half.open,
    ]);
    const ranked = recommend(catalog.candidates, learner, { limit: 24 });
    const results = new Map(
      await Promise.all(
        slots.flatMap((s) => {
          const candidate = s.doneKey ? byKey.get(s.doneKey) : undefined;
          if (!candidate) return [];
          return [
            this.doneResult(userId, candidate, half).then(
              (result) => [s.skill, result] as const,
            ),
          ];
        }),
      ),
    );

    return {
      dayKey,
      minutesPerDay: learner.minutesPerDay,
      slots: slots.map((s) => {
        const partial = s.doing ? doneView(s.doing.key) : null;
        const route = s.doing ? half.routes.get(s.doing.key) : undefined;
        return {
          skill: s.skill,
          state: s.state,
          item:
            s.state === 'DONE'
              ? doneView(s.doneKey)
              : partial
                ? { ...partial, reasons: [], route: route ?? partial.route }
                : s.pick
                  ? this.view(s.pick, learner.saved)
                  : null,
          done: s.done
            ? { ...s.done, result: results.get(s.skill) ?? null }
            : null,
          doing: s.doing
            ? { answered: s.doing.answered, total: s.doing.total }
            : null,
          nudged: s.nudged,
        };
      }),
      balance,
      // Open picks still to do, for clients that read the old list.
      items: slots
        .filter((s) => s.state === 'TODO' && s.pick?.status === 'OPEN')
        .map((s) => this.view(s.pick!, learner.saved)),
      more: moreChoices(ranked, taken, MORE_CHOICES).map((r) =>
        this.view(r, learner.saved),
      ),
      foundation: foundationPlan(
        await this.foundationInput(userId),
        FOUNDATION_ITEMS,
      ),
    };
  }

  /** What the learner got on a done item: right answers, or the AI's marks. */
  private async doneResult(
    userId: number,
    item: Catalog['candidates'][number],
    half: { scores: Map<string, number>; totals: Map<string, number> },
  ): Promise<TodayResult | null> {
    const key = contentKey(item);
    if (item.type === 'SPEAKING_SET') {
      return markedResult(
        half.totals.get(key) ?? 0,
        half.scores.get(key) ?? null,
      );
    }
    if (item.skill !== 'WRITING') {
      const latest = await this.prisma.submission.findFirst({
        where: { userId, quizId: item.id },
        select: { results: { select: { isCorrect: true } } },
        orderBy: { submittedAt: 'desc' },
      });
      return quizResult(latest?.results ?? []);
    }
    const tasks = await this.prisma.question.findMany({
      where: { quizId: item.id },
      select: { id: true, content: true },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
    });
    if (tasks.length === 0) return null;
    const { latest, summary } = await loadWritingExerciseProgress(
      this.prisma,
      userId,
      item.id,
      tasks.map((t) => t.id),
    );
    const picture =
      (tasks[0].content as { taskType?: unknown } | null)?.taskType ===
      PICTURE_SENTENCE;
    if (tasks.length > 1 && !picture) {
      return markedResult(tasks.length, summary.percent);
    }
    // One task, or a picture that stands alone: the newest mark, on its scale.
    const [newest] = [...latest.values()].sort(
      (a, b) => b.submissionId - a.submissionId,
    );
    return newest
      ? { kind: 'AI', score: newest.score, max: newest.maxScore }
      : null;
  }

  /**
   * The multi-part exercises touched today that are not finished, the newest
   * per skill: a speaking set with questions still to record, and a Writing
   * exercise with tasks still to grade (pictures stand alone). Also where
   * each one resumes, and the score of a set that is now complete.
   */
  private async halfDone(
    userId: number,
    catalog: Catalog,
    events: TodayEvent[],
    now: Date,
  ) {
    const open = new Set<string>();
    const scores = new Map<string, number>();
    const totals = new Map<string, number>();
    const routes = new Map<string, string>();
    const doing: Partial<Record<PracticeSkill, PartialItem>> = {};
    const byKey = new Map(catalog.candidates.map((c) => [contentKey(c), c]));

    const spoken = [...events]
      .filter((e) => e.contentType === 'SPEAKING_SET')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => ({
        key: eventKey(e, catalog.setKeyOfExercise),
        first: catalog.setKeyOfExercise.get(e.contentId) ?? e.contentId,
      }));
    const sets = new Map(spoken.map((s) => [s.key, s.first]));
    const exerciseIds = (first: number) =>
      catalog.setExercises.get(first)?.map((e) => e.id) ?? [];
    const recordings = sets.size
      ? await this.prisma.speakingSubmission.findMany({
          where: {
            userId,
            status: 'COMPLETED',
            exerciseId: { in: [...sets.values()].flatMap(exerciseIds) },
          },
          select: { exerciseId: true, overallScore: true },
          orderBy: { id: 'asc' },
        })
      : [];
    for (const [key, first] of sets) {
      const ids = exerciseIds(first);
      const progress = setProgress(
        ids,
        recordings.filter((r) => ids.includes(r.exerciseId)),
      );
      totals.set(key, progress.total);
      if (progress.percent !== null) scores.set(key, progress.percent);
      if (progress.nextId === null || progress.answered === 0) continue;
      open.add(key);
      doing.SPEAKING ??= {
        key,
        answered: progress.answered,
        total: progress.total,
      };
      const route = byKey.get(key)?.route;
      if (route) {
        routes.set(
          key,
          route.replace(/^\/speaking\/\d+/, `/speaking/${progress.nextId}`),
        );
      }
    }

    const writingIds = catalog.candidates
      .filter((c) => c.type === 'QUIZ' && c.skill === 'WRITING')
      .map((c) => c.id);
    const written = writingIds.length
      ? await this.prisma.submission.findMany({
          where: {
            userId,
            quizId: { in: writingIds },
            submittedAt: { gte: getLearnerDayStart(now) },
          },
          select: { quizId: true },
          orderBy: { submittedAt: 'desc' },
        })
      : [];
    const quizIds = [...new Set(written.map((s) => s.quizId))];
    const questions = quizIds.length
      ? await this.prisma.question.findMany({
          where: { quizId: { in: quizIds } },
          select: { id: true, quizId: true, content: true },
          orderBy: [{ order: 'asc' }, { id: 'asc' }],
        })
      : [];
    for (const quizId of quizIds) {
      const tasks = questions.filter((q) => q.quizId === quizId);
      const picture =
        (tasks[0]?.content as { taskType?: unknown } | null)?.taskType ===
        PICTURE_SENTENCE;
      if (tasks.length < 2 || picture) continue;
      const { summary } = await loadWritingExerciseProgress(
        this.prisma,
        userId,
        quizId,
        tasks.map((q) => q.id),
      );
      if (summary.complete || summary.answered === 0) continue;
      const key = contentKey({ type: 'QUIZ', id: quizId });
      open.add(key);
      doing.WRITING ??= {
        key,
        answered: summary.answered,
        total: summary.total,
      };
    }
    return { open, scores, totals, routes, doing };
  }

  /**
   * Where each daily-quest button opens: one exercise from the recommender, of
   * the kind the quest counts (quest-target.logic.ts). A quest with no fitting
   * open exercise is null and the client opens the skill's list.
   */
  async questTargets(
    userId: number,
    now = new Date(),
  ): Promise<Record<string, QuestTarget | null>> {
    const { catalog, learner } = await this.context(userId);
    const events = await this.prisma.learnerProgressEvent.findMany({
      where: { userId, createdAt: { gte: getLearnerDayStart(now) } },
      select: { contentType: true, contentId: true },
    });
    const doneKeys = new Set(
      events
        .filter((e) => e.contentType !== 'SPEAKING_SET')
        .map((e) => eventKey(e, catalog.setKeyOfExercise)),
    );
    const doneExerciseIds = new Set(
      events
        .filter((e) => e.contentType === 'SPEAKING_SET')
        .map((e) => e.contentId),
    );
    const ranked = PRACTICE_SKILLS.flatMap((skill) =>
      recommend(catalog.candidates, learner, {
        limit: QUEST_TARGET_POOL,
        skill,
      }),
    );
    return Object.fromEntries(
      QUEST_TARGET_TYPES.map((type) => [
        type,
        questTargetFor(
          type,
          ranked,
          { doneKeys, doneExerciseIds },
          catalog.setExercises,
        ),
      ]),
    );
  }

  /** The path of a learner past Mất gốc; null for a Mất gốc learner. */
  async levelRoadmap(userId: number) {
    const input = await this.foundationInput(userId);
    if (input.learner === 'STARTER') return null;
    const [{ catalog, learner }, profile] = await Promise.all([
      this.context(userId),
      this.getProfile(userId),
    ]);
    return buildLevelRoadmap({
      level: input.learner,
      grammar: input.grammar,
      decks: input.decks,
      skills: profile.skills.map((s) => ({
        skill: s.skill,
        unlockedLevel: s.unlockedLevel,
        done: s.progress.done,
        average: s.progress.average,
        nextRoute:
          recommend(catalog.candidates, learner, {
            limit: 1,
            skill: s.skill,
          })[0]?.candidate.route ?? null,
      })),
    });
  }

  /**
   * Grammar topics ranked for the learner. Grammar has no ability model, so
   * only level, first try, review and mastery count; no topic is locked.
   */
  async recommendedGrammar(userId: number) {
    const [profile, topics, attempts] = await Promise.all([
      this.prisma.learnerProfile.findUnique({ where: { userId } }),
      this.prisma.grammarTopic.findMany({
        where: { publicationStatus: 'PUBLISHED', questions: { some: {} } },
        select: { id: true, title: true, level: true, order: true },
      }),
      this.prisma.grammarAttempt.findMany({
        where: { userId },
        select: { topicId: true, score: true, createdAt: true },
      }),
    ]);
    return rankGrammar(
      withAttempts(topics, attempts),
      learnerLevelOf(profile),
      new Date(),
    );
  }

  /** Vocabulary and grammar progress, from the learner's own records. */
  private async foundationInput(userId: number) {
    const now = new Date();
    const [profile, topics, attempts, decks, progress, weakReading] =
      await Promise.all([
        this.prisma.learnerProfile.findUnique({ where: { userId } }),
        this.prisma.grammarTopic.findMany({
          where: { publicationStatus: 'PUBLISHED' },
          orderBy: { order: 'asc' },
          select: { id: true, title: true, level: true },
        }),
        this.prisma.grammarAttempt.findMany({
          where: { userId },
          select: { topicId: true, score: true },
        }),
        this.prisma.vocabTopic.findMany({
          where: {
            publicationStatus: 'PUBLISHED',
            categoryName: { not: 'SYSTEM_DICTIONARY' },
          },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            title: true,
            level: true,
            _count: { select: { words: true } },
          },
        }),
        this.prisma.userVocabWordProgress.findMany({
          where: { userId },
          select: {
            isMastered: true,
            nextReviewAt: true,
            word: { select: { topicId: true } },
          },
        }),
        this.prisma.learnerProgressEvent.findFirst({
          where: {
            userId,
            skill: 'READING',
            scorePercent: { lt: PROGRESS_AVERAGE },
          },
          select: { id: true },
        }),
      ]);
    const best = new Map<number, number>();
    for (const a of attempts)
      best.set(a.topicId, Math.max(best.get(a.topicId) ?? 0, a.score));
    const mastered = new Map<number, number>();
    for (const p of progress)
      if (p.isMastered)
        mastered.set(p.word.topicId, (mastered.get(p.word.topicId) ?? 0) + 1);
    // Due words, the one due first at the head: its deck is the one to open.
    const due = progress
      .filter((p) => p.nextReviewAt && p.nextReviewAt <= now)
      .sort((a, b) => a.nextReviewAt!.getTime() - b.nextReviewAt!.getTime());
    return {
      learner: learnerLevelOf(profile),
      dueWords: due.length,
      dueDeckId: due[0]?.word.topicId ?? null,
      readingToReview: weakReading !== null,
      grammar: topics.map((t) => ({ ...t, best: best.get(t.id) ?? null })),
      decks: decks.map((d) => ({
        id: d.id,
        title: d.title,
        level: d.level,
        total: d._count.words,
        mastered: mastered.get(d.id) ?? 0,
      })),
    };
  }

  /** "Tuần này": weekly targets per skill and a rough date for the next levels. */
  async week(userId: number) {
    const now = new Date();
    const { learner } = await this.context(userId);
    const start = weekStart(now);
    const [profile, events] = await Promise.all([
      this.prisma.learnerProfile.findUnique({ where: { userId } }),
      this.prisma.learnerProgressEvent.findMany({
        where: { userId },
        select: {
          skill: true,
          level: true,
          contentId: true,
          scorePercent: true,
          createdAt: true,
        },
      }),
    ]);
    const unlocked = await this.levelAccess.unlockedLevels(userId);
    const targets = weeklyTargets(
      learner.minutesPerDay,
      skillWeights(GOAL_SKILLS[learner.goal], weakestSkill(learner)),
    );
    const skills = PRACTICE_SKILLS.map((skill) => {
      const own = events.filter((e) => e.skill === skill);
      const atLevel = own.filter((e) => e.level === unlocked[skill]);
      const progress = {
        skill,
        unlockedLevel: unlocked[skill],
        done: levelProgress(atLevel).done,
      };
      return {
        ...progress,
        doneThisWeek: own.filter((e) => e.createdAt >= start).length,
        target: targets[skill],
        remaining: itemsToNextLevel(progress),
        nextLevelLabel: nextLevelLabel(unlocked[skill]),
      };
    });
    return {
      minutesPerDay: learner.minutesPerDay,
      weekStart: start,
      skills,
      estimate: estimateNextLevels({
        skills,
        minutesPerDay: learner.minutesPerDay,
        targetDate: profile?.targetDate ?? null,
        now,
      }),
    };
  }

  /** "Tiến bộ của bạn": attempts, averages and levels gained per skill. */
  async progress(userId: number) {
    const [events, placed, currentLevels] = await Promise.all([
      this.prisma.learnerProgressEvent.findMany({
        where: { userId },
        select: { skill: true, scorePercent: true, createdAt: true },
      }),
      this.prisma.levelUnlock.findMany({
        where: { userId, method: { in: ['PLACEMENT', 'SELF_CHOICE'] } },
        select: { skill: true, level: true },
      }),
      this.levelAccess.unlockedLevels(userId),
    ]);
    const startLevels: Partial<Record<PracticeSkill, PracticeLevel>> = {};
    for (const row of placed) {
      const known = startLevels[row.skill];
      if (!known || levelIndex(row.level) > levelIndex(known))
        startLevels[row.skill] = row.level;
    }
    return progressReport({ events, startLevels, currentLevels });
  }

  /** "Đề xuất cho bạn" on a skill page, locked items included with reasons. */
  /**
   * Open items ranked for each skill, from one catalog load: the diagnostic
   * advice cites these when its fixed references sit above the learner's
   * opened level.
   */
  async openBySkill(userId: number, skills: PracticeSkill[], limit = 12) {
    const { catalog, learner } = await this.context(userId);
    return new Map(
      skills.map(
        (skill) =>
          [
            skill,
            recommend(catalog.candidates, learner, { limit, skill }).map((r) =>
              this.view(r, learner.saved),
            ),
          ] as const,
      ),
    );
  }

  async recommendedForSkill(userId: number, skill: PracticeSkill) {
    const { catalog, learner } = await this.context(userId);
    return recommend(catalog.candidates, learner, {
      limit: 12,
      skill,
      includeLocked: true,
    }).map((r) => this.view(r, learner.saved));
  }

  async saved(userId: number) {
    const { catalog, learner } = await this.context(userId);
    return recommend(
      catalog.candidates.filter((c) => learner.saved.has(contentKey(c))),
      learner,
      { limit: 100, includeLocked: true },
    ).map((r) => this.view(r, learner.saved));
  }

  async saveItem(
    userId: number,
    contentType: LearningContentType,
    contentId: number,
  ) {
    const { catalog, learner } = await this.context(userId);
    const r = recommend(
      catalog.candidates.filter(
        (c) => c.type === contentType && c.id === contentId,
      ),
      { ...learner, history: new Map() },
      { limit: 1, includeLocked: true },
    )[0];
    if (!r) throw new NotFoundException('Không tìm thấy bài luyện này');
    const reason = r.reasons[0] ?? 'Bạn đã lưu bài này';
    await this.prisma.learningPlanItem.upsert({
      where: {
        userId_contentType_contentId: { userId, contentType, contentId },
      },
      create: {
        userId,
        contentType,
        contentId,
        skill: r.candidate.skill,
        level: r.candidate.level,
        reason,
        status: 'SAVED',
      },
      update: { status: 'SAVED', reason },
    });
    return { saved: true };
  }

  async unsaveItem(
    userId: number,
    contentType: LearningContentType,
    contentId: number,
  ) {
    await this.prisma.learningPlanItem.deleteMany({
      where: { userId, contentType, contentId },
    });
    return { saved: false };
  }

  /** The learner's profile and per-skill levels; defaults before onboarding. */
  async getProfile(userId: number) {
    await this.backfillPlacement(userId);
    const [profile, levels, events, unlocked] = await Promise.all([
      this.prisma.learnerProfile.findUnique({
        where: { userId },
        include: { trackRef: { select: { name: true } } },
      }),
      this.prisma.learnerSkillLevel.findMany({ where: { userId } }),
      this.prisma.learnerProgressEvent.findMany({
        where: { userId },
        select: {
          skill: true,
          level: true,
          contentId: true,
          scorePercent: true,
        },
      }),
      this.levelAccess.unlockedLevels(userId),
    ]);
    const track = profile?.track ?? GENERAL_TRACK;
    return {
      track,
      /** The track's name as admins set it ("Chung" for GENERAL). */
      trackName: profile?.trackRef?.name ?? (await this.trackName(track)),
      goal: profile?.goal ?? 'GENERAL',
      minutesPerDay: profile?.minutesPerDay ?? 15,
      targetDate: profile?.targetDate ?? null,
      selfLevel: profile?.selfLevel ?? null,
      placementLevel: profile?.placementLevel ?? null,
      placementSource: profile?.placementSource ?? 'NONE',
      onboarded: Boolean(profile?.onboardedAt),
      skills: PRACTICE_SKILLS.map((skill) => {
        const row = levels.find((l) => l.skill === skill);
        const unlockedLevel = unlocked[skill];
        return {
          skill,
          level: row?.level ?? null,
          unlockedLevel,
          source: row?.source ?? 'NONE',
          nextLevel: nextLevel(unlockedLevel),
          progress: levelProgress(
            events.filter(
              (e) => e.skill === skill && e.level === unlockedLevel,
            ),
          ),
        };
      }),
    };
  }

  /**
   * A four-skill diagnostic completed before placement existed (or never
   * re-read) has no placement yet: refreshing its result applies it once.
   */
  private async backfillPlacement(userId: number) {
    const profile = await this.prisma.learnerProfile.findUnique({
      where: { userId },
      select: { placementAttemptId: true },
    });
    if (profile?.placementAttemptId) return;
    const attempt = await this.prisma.diagnosticAttempt.findFirst({
      where: {
        userId,
        status: 'COMPLETED',
        scoringVersion: FOUR_SKILL_SCORING_VERSION,
      },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    if (attempt) await refreshFourSkillResult(this.prisma, attempt.id);
  }

  private async trackName(code: string) {
    const track = await this.prisma.learningTrack.findUnique({
      where: { code },
      select: { name: true },
    });
    return track?.name ?? code;
  }

  /**
   * A new choice must be an active track. The learner's current one is kept
   * even after an admin deactivates it, so saving other answers still works.
   */
  private async assertTrackChoice(code: string, current: string) {
    if (code === current) return;
    const active = await this.prisma.learningTrack.findFirst({
      where: { code, isActive: true },
      select: { code: true },
    });
    if (
      unavailableTracks([code], [current], active ? [active.code] : []).length
    )
      throw new BadRequestException(
        'Lĩnh vực này không tồn tại hoặc đã tắt. Hãy chọn lĩnh vực khác.',
      );
  }

  async updateProfile(userId: number, dto: UpdateLearnerProfileDto) {
    const current = await this.prisma.learnerProfile.findUnique({
      where: { userId },
    });
    if (dto.selfLevel && current?.placementSource === 'DIAGNOSTIC')
      throw new ConflictException(
        'Bạn đã có mức luyện tập từ bài đánh giá đầu vào. Mức cao hơn được mở qua bài kiểm tra mở khóa hoặc tiến độ luyện tập.',
      );
    if (dto.track)
      await this.assertTrackChoice(dto.track, current?.track ?? GENERAL_TRACK);
    const data = {
      ...(dto.track ? { track: dto.track } : {}),
      ...(dto.goal ? { goal: dto.goal } : {}),
      ...(dto.minutesPerDay ? { minutesPerDay: dto.minutesPerDay } : {}),
      ...(dto.targetDate !== undefined
        ? { targetDate: dto.targetDate ? new Date(dto.targetDate) : null }
        : {}),
      ...(dto.onboarded && !current?.onboardedAt
        ? { onboardedAt: new Date() }
        : {}),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.learnerProfile.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
      if (dto.selfLevel) await applySelfLevel(tx, userId, dto.selfLevel);
    });
    return this.getProfile(userId);
  }
}
