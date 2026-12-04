import {
  rankGrammar,
  type GrammarCandidate,
} from './grammar-recommendation.logic';

const now = new Date('2026-12-04T05:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

const topic = (
  id: number,
  extra: Partial<GrammarCandidate> = {},
): GrammarCandidate => ({
  id,
  title: `Topic ${id}`,
  level: 'BASIC',
  order: id,
  best: null,
  lastAt: null,
  ...extra,
});

const ids = (list: { id: number }[]) => list.map((r) => r.id);

describe('rankGrammar', () => {
  it('prefers the own level, then one above, one below, two below', () => {
    const out = rankGrammar(
      [
        topic(1, { level: 'STARTER' }),
        topic(2, { level: 'ADVANCED' }),
        topic(3, { level: 'BASIC' }),
        topic(4, { level: 'INTERMEDIATE' }),
      ],
      'INTERMEDIATE',
      now,
    );
    // own 4 (+1), one above 2 (+0.5), one below 3 (+0.3), two below 1 (-1)
    expect(ids(out)).toEqual([4, 2, 3, 1]);
    expect(out[0].score).toBe(1.5);
    expect(out[0].reasons).toEqual(['Vừa sức mức Trung cấp của bạn']);
    expect(out[3].reasons).toEqual(['Ôn nền tảng']);
  });

  it('puts a failed topic first once two days have passed, not before', () => {
    const failedOld = topic(2, { best: 40, lastAt: daysAgo(3) });
    const failedNew = topic(3, { best: 40, lastAt: daysAgo(1) });
    const out = rankGrammar([topic(1), failedOld, failedNew], 'BASIC', now);
    // 2: 1 + 0.6; 1: 1 + 0.5 (never tried); 3: 1
    expect(ids(out)).toEqual([2, 1, 3]);
    expect(out[0].reasons).toContain('Ôn lại bài chưa đạt');
    expect(out[2].reasons).not.toContain('Ôn lại bài chưa đạt');
  });

  it('sinks a topic already scored 80 or more', () => {
    const out = rankGrammar(
      [topic(1, { best: 80, lastAt: daysAgo(5) }), topic(2)],
      'BASIC',
      now,
    );
    expect(ids(out)).toEqual([2, 1]);
    expect(out[1].score).toBe(-0.5);
  });

  it('keeps the authored order between equal scores and returns at most four', () => {
    const out = rankGrammar(
      [5, 4, 3, 2, 1].map((id) => topic(id, { order: 10 - id })),
      'BASIC',
      now,
    );
    expect(ids(out)).toEqual([5, 4, 3, 2]);
  });

  it('answers nothing for an empty catalog', () => {
    expect(rankGrammar([], 'BASIC', now)).toEqual([]);
  });
});
