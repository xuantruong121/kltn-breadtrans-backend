import { questTargetFor, type SetMember } from './quest-target.logic';
import {
  contentKey,
  type Candidate,
  type Recommendation,
} from './recommendation.logic';

const rec = (
  c: Partial<Candidate> & Pick<Candidate, 'type' | 'id' | 'skill'>,
  o: Partial<Recommendation> = {},
): Recommendation => ({
  candidate: {
    level: 'BASIC',
    title: `${c.skill} ${c.id}`,
    route: c.type === 'QUIZ' ? `/${c.skill.toLowerCase()}/${c.id}` : '',
    difficulty: 0,
    tracks: [],
    kinds: [],
    planLocked: false,
    requiredPlan: 'FREE',
    minutes: 10,
    ...c,
  },
  status: 'OPEN',
  score: 1,
  predictedSuccess: 0.7,
  reasons: [],
  ...o,
});

const none = {
  doneKeys: new Set<string>(),
  doneExerciseIds: new Set<number>(),
};
const noSets = new Map<number, SetMember[]>();

const set = (firstId: number, kinds: string[]) => {
  const members = kinds.map((k, i) => ({ id: firstId + i, taskType: k }));
  return {
    members,
    recommendation: rec(
      {
        type: 'SPEAKING_SET',
        id: firstId,
        skill: 'SPEAKING',
        route: `/speaking/${firstId}?set=set-${firstId}`,
        kinds: [...new Set(kinds)],
      },
      { score: 2 },
    ),
  };
};

describe('questTargetFor: quizzes', () => {
  it('Listening and Reading take the best-ranked quiz of that skill', () => {
    const ranked = [
      rec({ type: 'QUIZ', id: 1, skill: 'READING' }, { score: 5 }),
      rec({ type: 'QUIZ', id: 2, skill: 'LISTENING' }, { score: 1 }),
      rec({ type: 'QUIZ', id: 3, skill: 'LISTENING' }, { score: 3 }),
    ];
    expect(questTargetFor('DO_LISTENING', ranked, none, noSets)?.route).toBe(
      '/listening/3',
    );
    expect(questTargetFor('DO_READING', ranked, none, noSets)?.route).toBe(
      '/reading/1',
    );
  });

  it('skips a locked item and a quiz already attempted today', () => {
    const done = rec({ type: 'QUIZ', id: 3, skill: 'LISTENING' }, { score: 9 });
    const locked = rec(
      { type: 'QUIZ', id: 4, skill: 'LISTENING' },
      { score: 8, status: 'LOCKED_PLAN' },
    );
    const next = rec({ type: 'QUIZ', id: 5, skill: 'LISTENING' }, { score: 1 });
    const target = questTargetFor(
      'DO_LISTENING',
      [done, locked, next],
      { ...none, doneKeys: new Set([contentKey(done.candidate)]) },
      noSets,
    );
    expect(target?.route).toBe('/listening/5');
  });

  it('Writing prefers a picture over an email task', () => {
    const ranked = [
      rec(
        { type: 'QUIZ', id: 7, skill: 'WRITING', kinds: ['WRITING_EMAIL'] },
        { score: 9 },
      ),
      rec(
        { type: 'QUIZ', id: 8, skill: 'WRITING', kinds: ['WRITING_PICTURE'] },
        { score: 1 },
      ),
    ];
    expect(questTargetFor('DO_WRITING', ranked, none, noSets)?.route).toBe(
      '/writing/8',
    );
    expect(questTargetFor('DO_WRITING', [ranked[0]], none, noSets)?.route).toBe(
      '/writing/7',
    );
  });

  it('PERFECT_QUIZ takes the Listening or Reading quiz most likely to be right', () => {
    const ranked = [
      rec(
        { type: 'QUIZ', id: 1, skill: 'READING' },
        { score: 5, predictedSuccess: 0.6 },
      ),
      rec(
        { type: 'QUIZ', id: 2, skill: 'LISTENING' },
        { score: 1, predictedSuccess: 0.9 },
      ),
      rec(
        { type: 'QUIZ', id: 3, skill: 'WRITING' },
        { score: 9, predictedSuccess: 0.99 },
      ),
    ];
    expect(questTargetFor('PERFECT_QUIZ', ranked, none, noSets)?.route).toBe(
      '/listening/2',
    );
  });

  it('COMPLETE_QUIZ takes the best of Listening, Reading and Writing', () => {
    const ranked = [
      rec({ type: 'QUIZ', id: 1, skill: 'READING' }, { score: 1 }),
      rec({ type: 'QUIZ', id: 3, skill: 'WRITING' }, { score: 4 }),
    ];
    expect(questTargetFor('COMPLETE_QUIZ', ranked, none, noSets)?.route).toBe(
      '/writing/3',
    );
  });

  it('returns null when nothing fits, and for an unknown quest', () => {
    expect(questTargetFor('DO_LISTENING', [], none, noSets)).toBeNull();
    expect(
      questTargetFor(
        'DO_VOCAB',
        [rec({ type: 'QUIZ', id: 1, skill: 'READING' })],
        none,
        noSets,
      ),
    ).toBeNull();
    const speakingOnly = set(100, ['READ_ALOUD']);
    expect(
      questTargetFor(
        'DO_LISTENING',
        [speakingOnly.recommendation],
        none,
        noSets,
      ),
    ).toBeNull();
  });
});

describe('questTargetFor: Speaking sets', () => {
  const read = set(100, ['READ_ALOUD', 'READ_ALOUD', 'PRONUNCIATION_DRILL']);
  const free = set(200, ['DESCRIBE_PICTURE', 'EXPRESS_OPINION']);
  const members = new Map<number, SetMember[]>([
    [100, read.members],
    [200, free.members],
  ]);
  const ranked = [read.recommendation, free.recommendation];

  it('"Thực hành phát âm" opens a read-aloud set at its first exercise', () => {
    expect(
      questTargetFor('PRACTICE_SPEAKING', ranked, none, members)?.route,
    ).toBe('/speaking/100?set=set-100');
  });

  it('"Luyện Speaking" opens a free-speech set, never a read-aloud one', () => {
    expect(questTargetFor('DO_SPEAKING', ranked, none, members)?.route).toBe(
      '/speaking/200?set=set-200',
    );
  });

  it('moves on to the first exercise of the set not done today', () => {
    const target = questTargetFor(
      'PRACTICE_SPEAKING',
      ranked,
      { ...none, doneExerciseIds: new Set([100, 101]) },
      members,
    );
    expect(target?.route).toBe('/speaking/102?set=set-100');
  });

  it('skips a set whose every exercise was done today', () => {
    const second = set(300, ['READ_ALOUD']);
    const all = new Map(members).set(300, second.members);
    const target = questTargetFor(
      'PRACTICE_SPEAKING',
      [read.recommendation, second.recommendation],
      { ...none, doneExerciseIds: new Set([100, 101, 102]) },
      all,
    );
    expect(target?.route).toBe('/speaking/300?set=set-300');
  });

  it('returns null when every fitting set is done or locked', () => {
    expect(
      questTargetFor(
        'PRACTICE_SPEAKING',
        [{ ...read.recommendation, status: 'LOCKED_LEVEL' }],
        none,
        members,
      ),
    ).toBeNull();
    expect(
      questTargetFor(
        'PRACTICE_SPEAKING',
        [read.recommendation],
        { ...none, doneExerciseIds: new Set([100, 101, 102]) },
        members,
      ),
    ).toBeNull();
  });
});
