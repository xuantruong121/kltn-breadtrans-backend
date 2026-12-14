import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  getBusinessDayKey,
  getBusinessDayStart,
} from '../../common/time/business-time.util';
import { weekStart } from '../learning-path/week.logic';
import { MistakesService } from '../mistakes/mistakes.service';
import {
  PRACTICE_SCORE_NOTE,
  daysUntil,
  focusSkill,
  lastWeekLabel,
  summarizeWeeks,
  weeklyPlan,
} from './weekly-report.logic';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS = 50;
/** An item whose content was hidden or removed since it was done. */
const UNTITLED = 'Bài luyện';

/** What the learner opens from the Monday report notification. */
@Injectable()
export class WeeklyReportService {
  private readonly logger = new Logger(WeeklyReportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mistakes: MistakesService,
  ) {}

  /**
   * The report sent on Monday `week`: the seven days before it, for this
   * learner only. A suggestion comes with it only while that week is running.
   */
  async report(userId: number, week: string, now = new Date()) {
    const thisWeek = this.monday(week, now);
    const lastStart = new Date(thisWeek.getTime() - 7 * DAY_MS);
    const [profile, levels, events] = await Promise.all([
      this.prisma.learnerProfile.findUnique({
        where: { userId },
        select: { goal: true, minutesPerDay: true, targetDate: true },
      }),
      this.prisma.learnerSkillLevel.findMany({
        where: { userId },
        select: {
          skill: true,
          level: true,
          unlockedLevel: true,
          ability: true,
        },
      }),
      // Two weeks to compare, plus what was done since the report.
      this.prisma.learnerProgressEvent.findMany({
        where: {
          userId,
          createdAt: { gte: new Date(lastStart.getTime() - 7 * DAY_MS) },
        },
        select: {
          id: true,
          skill: true,
          contentType: true,
          contentId: true,
          scorePercent: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const { weakest, targets } = weeklyPlan(profile, levels);
    const skills = summarizeWeeks({ events, weekStart: thisWeek, targets });
    const lastWeek = events
      .filter((e) => e.createdAt >= lastStart && e.createdAt < thisWeek)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const shown = lastWeek.slice(0, MAX_ITEMS);
    const titles = await this.titles(shown);

    const current = thisWeek.getTime() === weekStart(now).getTime();
    const focus = focusSkill(skills, weakest);

    return {
      week,
      label: lastWeekLabel(thisWeek),
      total: lastWeek.length,
      studyDays: new Set(lastWeek.map((e) => getBusinessDayKey(e.createdAt)))
        .size,
      skills,
      items: shown.map((e) => ({
        id: e.id,
        skill: e.skill,
        title: titles.get(`${e.contentType}:${e.contentId}`) ?? UNTITLED,
        scorePercent: e.scorePercent,
        createdAt: e.createdAt,
      })),
      mistakeTags: await this.mistakeTags(userId, lastStart, thisWeek),
      suggestion: current
        ? {
            skill: focus?.skill ?? null,
            done: focus
              ? events.filter(
                  (e) => e.skill === focus.skill && e.createdAt >= thisWeek,
                ).length
              : 0,
            target: focus?.target ?? 0,
            daysToExam: daysUntil(profile?.targetDate ?? null, now),
          }
        : null,
      scoreNote: PRACTICE_SCORE_NOTE,
    };
  }

  private monday(week: string, now: Date): Date {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(week)
      ? getBusinessDayStart(week)
      : null;
    if (
      !start ||
      Number.isNaN(start.getTime()) ||
      weekStart(start).getTime() !== start.getTime() ||
      start > weekStart(now)
    )
      throw new BadRequestException('Tuần báo cáo không hợp lệ.');
    return start;
  }

  private async titles(events: { contentType: string; contentId: number }[]) {
    const ids = (type: string) => [
      ...new Set(
        events.filter((e) => e.contentType === type).map((e) => e.contentId),
      ),
    ];
    const quizIds = ids('QUIZ');
    const exerciseIds = ids('SPEAKING_SET');
    const where = (list: number[]) => ({
      id: { in: list },
      publicationStatus: 'PUBLISHED' as const,
    });
    const [quizzes, exercises] = await Promise.all([
      quizIds.length
        ? this.prisma.quiz.findMany({
            where: where(quizIds),
            select: { id: true, title: true },
          })
        : [],
      exerciseIds.length
        ? this.prisma.speakingExercise.findMany({
            where: where(exerciseIds),
            select: { id: true, title: true },
          })
        : [],
    ]);
    return new Map<string, string>([
      ...quizzes.map((q) => [`QUIZ:${q.id}`, q.title] as const),
      ...exercises.map((e) => [`SPEAKING_SET:${e.id}`, e.title] as const),
    ]);
  }

  /** The notebook is extra: without it the report still opens. */
  private async mistakeTags(userId: number, from: Date, until: Date) {
    try {
      return await this.mistakes.tagsBetween(userId, from, until);
    } catch (error) {
      this.logger.warn(
        `weekly_report_mistakes_failed user=${userId}: ${String(error).slice(0, 160)}`,
      );
      return [];
    }
  }
}
