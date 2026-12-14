import { BadRequestException } from '@nestjs/common';

import { WeeklyReportService } from './weekly-report.service';
import { PRACTICE_SCORE_NOTE } from './weekly-report.logic';

const at = (iso: string) => new Date(iso);
// Wednesday of the week that starts Monday 2026-11-16.
const now = at('2026-11-18T12:00:00+07:00');

const event = (
  id: number,
  skill: string,
  scorePercent: number,
  iso: string,
  contentType = 'QUIZ',
  contentId = id,
) => ({ id, skill, scorePercent, contentType, contentId, createdAt: at(iso) });

function build(events: ReturnType<typeof event>[]) {
  const prisma = {
    learnerProfile: {
      findUnique: jest.fn().mockResolvedValue({
        goal: 'GENERAL',
        minutesPerDay: 30,
        targetDate: at('2026-11-28T00:00:00+07:00'),
      }),
    },
    learnerSkillLevel: { findMany: jest.fn().mockResolvedValue([]) },
    learnerProgressEvent: { findMany: jest.fn().mockResolvedValue(events) },
    quiz: {
      findMany: jest.fn().mockResolvedValue([{ id: 1, title: 'At the bank' }]),
    },
    speakingExercise: {
      findMany: jest.fn().mockResolvedValue([{ id: 7, title: 'Order food' }]),
    },
  };
  const mistakes = {
    tagsBetween: jest.fn().mockResolvedValue(['Giới từ']),
  };
  const service = new WeeklyReportService(prisma as never, mistakes as never);
  return { service, prisma, mistakes };
}

describe('WeeklyReportService', () => {
  const events = [
    // Last week: 09/11 - 15/11.
    event(1, 'LISTENING', 80, '2026-11-09T09:00:00+07:00'),
    event(2, 'SPEAKING', 92, '2026-11-09T20:00:00+07:00', 'SPEAKING_SET', 7),
    event(3, 'LISTENING', 60, '2026-11-12T09:00:00+07:00', 'QUIZ', 99),
    // The week before.
    event(4, 'SPEAKING', 67, '2026-11-03T09:00:00+07:00', 'SPEAKING_SET', 7),
    // This week.
    event(5, 'WRITING', 50, '2026-11-17T09:00:00+07:00'),
  ];

  it('reports the week before the given Monday, newest item first', async () => {
    const { service, prisma, mistakes } = build(events);
    const report = await service.report(19, '2026-11-16', now);

    expect(report).toMatchObject({
      week: '2026-11-16',
      label: '09/11 – 15/11',
      total: 3,
      studyDays: 2,
      mistakeTags: ['Giới từ'],
      scoreNote: PRACTICE_SCORE_NOTE,
    });
    expect(report.skills.find((s) => s.skill === 'SPEAKING')).toMatchObject({
      count: 1,
      average: 92,
      previousAverage: 67,
    });
    expect(report.items.map((i) => [i.id, i.title, i.scorePercent])).toEqual([
      [3, 'Bài luyện', 60],
      [2, 'Order food', 92],
      [1, 'At the bank', 80],
    ]);
    // Only the caller's rows, and only the reported week's mistakes.
    expect(prisma.learnerProgressEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 19 }),
      }),
    );
    expect(mistakes.tagsBetween).toHaveBeenCalledWith(
      19,
      at('2026-11-09T00:00:00+07:00'),
      at('2026-11-16T00:00:00+07:00'),
    );
  });

  it('suggests a skill for the current week with what is done so far', async () => {
    const { service } = build(events);
    const { suggestion } = await service.report(19, '2026-11-16', now);

    expect(suggestion).toMatchObject({ skill: 'READING', done: 0 });
    expect(suggestion!.target).toBeGreaterThan(0);
    expect(suggestion!.daysToExam).toBe(10);
  });

  it('gives no suggestion for an older week', async () => {
    const { service } = build(events);
    const report = await service.report(19, '2026-11-09', now);

    expect(report.total).toBe(1);
    expect(report.suggestion).toBeNull();
  });

  it('reports an empty week without failing', async () => {
    const { service, prisma } = build([]);
    const report = await service.report(19, '2026-11-16', now);

    expect(report).toMatchObject({ total: 0, studyDays: 0, items: [] });
    expect(prisma.quiz.findMany).not.toHaveBeenCalled();
  });

  it.each(['', 'abc', '2026-11-17', '2026-11-23', '2026-13-05'])(
    'rejects %p: not a past or current Monday',
    async (week) => {
      const { service } = build(events);
      await expect(service.report(19, week, now)).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it('still reports when the mistake notebook fails', async () => {
    const { service, mistakes } = build(events);
    mistakes.tagsBetween.mockRejectedValue(new Error('down'));
    const report = await service.report(19, '2026-11-16', now);

    expect(report.mistakeTags).toEqual([]);
    expect(report.total).toBe(3);
  });
});
