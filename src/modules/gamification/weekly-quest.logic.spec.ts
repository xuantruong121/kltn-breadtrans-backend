import {
  learnerWeek,
  studyDayCount,
  WEEKLY_QUESTS,
} from './weekly-quest.logic';

const vn = (local: string) => new Date(`${local}+07:00`);

describe('weekly quests', () => {
  it('gives two quests of 30 Bánh Mì and no XP', () => {
    expect(
      WEEKLY_QUESTS.map((q) => [
        q.type,
        q.targetValue,
        q.rewardBanh,
        q.rewardXP,
      ]),
    ).toEqual([
      ['WEEKLY_STUDY_DAYS', 5, 30, 0],
      ['WEEKLY_EXERCISES', 10, 30, 0],
    ]);
  });

  it('runs a week from Monday 00:01 to the next Monday 00:01, Vietnam time', () => {
    const week = learnerWeek('2026-12-06'); // a Sunday
    expect(week.start).toEqual(vn('2026-11-30T00:01:00'));
    expect(week.end).toEqual(vn('2026-12-07T00:01:00'));
    expect(learnerWeek('2026-11-30').key).toBe(week.key);
    expect(learnerWeek('2026-12-07').key).not.toBe(week.key);
  });

  it('counts each learner day once', () => {
    expect(
      studyDayCount([
        vn('2026-11-30T08:00:00'),
        vn('2026-11-30T22:00:00'),
        vn('2026-12-01T00:00:30'), // still Monday for the learner
        vn('2026-12-01T00:01:00'),
        vn('2026-12-03T09:00:00'),
      ]),
    ).toBe(3);
    expect(studyDayCount([])).toBe(0);
  });
});
