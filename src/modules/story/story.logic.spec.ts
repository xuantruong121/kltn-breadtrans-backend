import {
  MAX_HINTS,
  StoryRuleError,
  accuse,
  answer,
  currentQuestion,
  endingFor,
  hint,
  newState,
  orderedOptions,
  publicView,
  starsFor,
  validateCase,
} from './story.logic';
import type { StoryCase, StoryLine } from './story.types';

const line = (
  id: string,
  speaker: StoryLine['speaker'],
  text: string,
): StoryLine => ({
  id,
  speaker,
  text,
  textVi: `vi:${text}`,
});

/** A small case: two interrogation questions, one listening, then the board. */
const mini: StoryCase = {
  id: 'mini',
  title: 'Mini',
  titleVi: 'Mini',
  level: 'BASIC',
  blurbVi: 'Vụ thử',
  introVi: ['Mở đầu.'],
  suspects: [
    { id: 'ben', name: 'Ben', role: 'apprentice', roleVi: 'thợ phụ' },
    { id: 'cora', name: 'Cora', role: 'driver', roleVi: 'tài xế' },
    { id: 'victor', name: 'Victor', role: 'rival', roleVi: 'đối thủ' },
  ],
  clues: [
    {
      id: 'k1',
      text: 'Only Ben has a key.',
      textVi: 'Chỉ Ben có chìa.',
      strong: true,
    },
    {
      id: 'k2',
      text: 'The lights were on.',
      textVi: 'Đèn sáng.',
      strong: true,
    },
    {
      id: 'k3',
      text: 'A letter for Ben.',
      textVi: 'Thư gửi Ben.',
      strong: true,
    },
    { id: 'c1', text: 'Cora came at nine.', textVi: 'Cora đến lúc chín giờ.' },
    {
      id: 'b1',
      text: 'Cora saw a shadow.',
      textVi: 'Cora thấy bóng người.',
      strong: true,
    },
  ],
  steps: [
    {
      id: 's1',
      kind: 'interrogate',
      place: 'counter',
      title: 'Ben',
      lines: [line('s1-l1', 'ben', 'Hello.')],
      questions: [
        {
          id: 's1-q1',
          prompt: 'Ask who has a key.',
          promptVi: 'Hỏi ai có chìa.',
          suspectId: 'ben',
          options: [
            { id: 'a', text: 'Who has a key?', rapport: 1 },
            { id: 'b', text: 'Who key have you?' },
            { id: 'c', text: 'Give me the key now!', rapport: -1 },
          ],
          correctId: 'a',
          reply: line('s1-r1', 'ben', 'Only me.'),
          wrongReplies: { c: line('s1-w1', 'ben', 'Do not shout.') },
          clueId: 'k1',
        },
      ],
    },
    {
      id: 's2',
      kind: 'listen',
      place: 'phone',
      title: 'Voicemail',
      lines: [line('s2-l1', 'cora', 'It is nine. The lights are on.')],
      questions: [
        {
          id: 's2-q1',
          prompt: 'What time?',
          promptVi: 'Mấy giờ?',
          options: [
            { id: 'a', text: 'Nine' },
            { id: 'b', text: 'Ten' },
            { id: 'c', text: 'Eight' },
          ],
          correctId: 'a',
          clueId: 'c1',
        },
        {
          id: 's2-q2',
          prompt: 'What was on?',
          promptVi: 'Cái gì sáng?',
          options: [
            { id: 'a', text: 'The lights' },
            { id: 'b', text: 'The oven' },
          ],
          correctId: 'a',
          clueId: 'k2',
        },
      ],
    },
    {
      id: 's3',
      kind: 'interrogate',
      place: 'back-door',
      title: 'Cora',
      lines: [line('s3-l1', 'cora', 'Hi.')],
      questions: [
        {
          id: 's3-q1',
          prompt: 'Ask what she saw.',
          promptVi: 'Hỏi cô ấy thấy gì.',
          suspectId: 'cora',
          options: [
            { id: 'a', text: 'What did you see?', rapport: 1 },
            { id: 'b', text: 'What you saw?' },
          ],
          correctId: 'a',
          reply: line('s3-r1', 'cora', 'A shadow.'),
        },
        {
          id: 's3-q2',
          prompt: 'Ask where she was.',
          promptVi: 'Hỏi cô ấy ở đâu.',
          suspectId: 'cora',
          options: [
            { id: 'a', text: 'Where were you?', rapport: 1 },
            { id: 'b', text: 'Where you was?' },
          ],
          correctId: 'a',
          reply: line('s3-r2', 'cora', 'Outside.'),
          clueId: 'k3',
        },
      ],
    },
  ],
  rapportBonus: [
    {
      suspectId: 'cora',
      min: 2,
      clueId: 'b1',
      line: line('bonus-1', 'cora', 'One more thing.'),
    },
  ],
  culpritId: 'ben',
  proofs: [
    ['k1', 'k2'],
    ['k1', 'k3'],
    ['k2', 'k3'],
  ],
  closing: {
    id: 'closing',
    prompt: 'The thief used a ___.',
    promptVi: 'Tên trộm dùng ___.',
    options: [
      { id: 'a', text: 'key' },
      { id: 'b', text: 'pen' },
    ],
    correctId: 'a',
  },
  endings: [
    { stars: 3, text: 'Great.', textVi: 'Tuyệt.' },
    { stars: 2, text: 'Good.', textVi: 'Tốt.' },
    { stars: 1, text: 'Fine.', textVi: 'Được.' },
  ],
  rapportEpilogue: { text: 'Cora waves.', textVi: 'Cora vẫy tay.' },
  words: [{ en: 'key', vi: 'chìa khóa' }],
};

/** Plays every question right, in order, until the board. */
function playRight(state = newState()) {
  let s = state;
  while (s.phase === 'investigate') {
    const q = currentQuestion(mini, s)!;
    s = answer(mini, s, q.correctId).state;
  }
  return s;
}

describe('story.logic: moving through a case', () => {
  it('starts on the first question of the first step', () => {
    const s = newState();
    expect(s.phase).toBe('investigate');
    expect(currentQuestion(mini, s)?.id).toBe('s1-q1');
  });

  it('a right answer earns its clue, answers back, and moves on to the next step', () => {
    const r = answer(mini, newState(), 'a');
    expect(r.correct).toBe(true);
    expect(r.clueIds).toEqual(['k1']);
    expect(r.reply?.text).toBe('Only me.');
    expect(r.state.clues).toEqual(['k1']);
    expect(currentQuestion(mini, r.state)?.id).toBe('s2-q1');
  });

  it('stays inside a step until all its questions are answered', () => {
    let s = answer(mini, newState(), 'a').state;
    s = answer(mini, s, 'a').state;
    expect(currentQuestion(mini, s)?.id).toBe('s2-q2');
    s = answer(mini, s, 'a').state;
    expect(currentQuestion(mini, s)?.id).toBe('s3-q1');
  });

  it('a wrong answer costs a mistake, gives no clue and keeps the question open', () => {
    const r = answer(mini, newState(), 'b');
    expect(r.correct).toBe(false);
    expect(r.clueIds).toEqual([]);
    expect(r.state.mistakes).toBe(1);
    expect(r.state.struck['s1-q1']).toEqual(['b']);
    expect(currentQuestion(mini, r.state)?.id).toBe('s1-q1');
  });

  it('a wrong answer can make the suspect reply in a way that fits it', () => {
    const r = answer(mini, newState(), 'c');
    expect(r.reply?.text).toBe('Do not shout.');
  });

  it('an option that is not in the question is refused', () => {
    expect(() => answer(mini, newState(), 'zzz')).toThrow(StoryRuleError);
  });

  it('an option that was already struck out cannot be picked again', () => {
    const wrong = answer(mini, newState(), 'b').state;
    expect(() => answer(mini, wrong, 'b')).toThrow(StoryRuleError);
  });

  it('the same clue is never counted twice', () => {
    const s = { ...newState(), clues: ['k1'] };
    const r = answer(mini, s, 'a');
    expect(r.clueIds).toEqual([]);
    expect(r.state.clues).toEqual(['k1']);
  });

  it('reaches the board after the last step', () => {
    const s = playRight();
    expect(s.phase).toBe('accuse');
    expect(currentQuestion(mini, s)).toBeNull();
    expect(() => answer(mini, s, 'a')).toThrow(StoryRuleError);
  });
});

describe('story.logic: how much a suspect likes the learner', () => {
  it('polite answers raise it and rude ones lower it', () => {
    const polite = answer(mini, newState(), 'a').state;
    expect(polite.rapport.ben).toBe(1);
    const rude = answer(mini, newState(), 'c').state;
    expect(rude.rapport.ben).toBe(-1);
  });

  it('opens a bonus clue when the learner is liked enough at the end of the step', () => {
    const s = playRight();
    expect(s.rapport.cora).toBe(2);
    expect(s.clues).toContain('b1');
  });

  it('keeps the bonus clue back when the learner was not liked enough', () => {
    let s = answer(mini, newState(), 'a').state;
    s = answer(mini, s, 'a').state;
    s = answer(mini, s, 'a').state;
    s = answer(mini, s, 'b').state; // Cora, not polite
    s = answer(mini, s, 'a').state;
    s = answer(mini, s, 'a').state;
    expect(s.phase).toBe('accuse');
    expect(s.rapport.cora ?? 0).toBeLessThan(2);
    expect(s.clues).not.toContain('b1');
  });
});

describe('story.logic: hints', () => {
  it('translates the question and strikes out one wrong option', () => {
    const r = hint(mini, newState());
    expect(r.promptVi).toBe('Hỏi ai có chìa.');
    expect(r.linesVi).toEqual(['vi:Hello.']);
    expect(['b', 'c']).toContain(r.struckOptionId);
    expect(r.state.hints).toBe(1);
    expect(r.state.struck['s1-q1']).toContain(r.struckOptionId);
  });

  it('asking twice about the same question costs once and strikes nothing more', () => {
    const first = hint(mini, newState());
    const again = hint(mini, first.state);
    expect(again.state.hints).toBe(1);
    expect(again.struckOptionId).toBeNull();
  });

  it(`stops after ${MAX_HINTS} hints in a case`, () => {
    let s = newState();
    for (let i = 0; i < MAX_HINTS; i += 1) {
      s = hint(mini, s).state;
      s = answer(mini, s, currentQuestion(mini, s)!.correctId).state;
    }
    expect(s.hints).toBe(MAX_HINTS);
    expect(() => hint(mini, s)).toThrow(StoryRuleError);
  });

  it('keeps at least two options on the table', () => {
    const first = hint(mini, newState());
    expect(first.struckOptionId).not.toBeNull();
    // Two options are left; a hint on another question may not strike one more.
    const second = hint(mini, { ...first.state, hinted: [] });
    expect(second.struckOptionId).toBeNull();
  });
});

describe('story.logic: the accusation', () => {
  it('needs the board: refused before the investigation is over', () => {
    expect(() => accuse(mini, newState(), 'ben', ['k1', 'k2'])).toThrow(
      StoryRuleError,
    );
  });

  it('a right culprit with a pair that proves it moves on to the closing sentence', () => {
    const r = accuse(mini, playRight(), 'ben', ['k1', 'k2']);
    expect(r.verdict).toBe('ok');
    expect(r.state.phase).toBe('closing');
  });

  it('a clue that was never found is refused, not judged', () => {
    const early = { ...playRight(), clues: ['k1', 'k2'] };
    const r = accuse(mini, early, 'ben', ['k3', 'k1']);
    // k3 was not found yet, so this one is refused rather than judged.
    expect(r.verdict).toBe('unknown_clue');
    expect(r.state.accuseMisses).toBe(0);
  });

  it('a wrong culprit costs two mistakes and the case stays open', () => {
    const r = accuse(mini, playRight(), 'victor', ['k1', 'k2']);
    expect(r.verdict).toBe('culprit');
    expect(r.state.phase).toBe('accuse');
    expect(r.state.accuseMisses).toBe(1);
  });

  it('the right culprit with clues that do not prove it is told so', () => {
    const r = accuse(mini, playRight(), 'ben', ['c1', 'b1']);
    expect(r.verdict).toBe('proof');
    expect(r.state.accuseMisses).toBe(1);
  });

  it('refuses a clue the learner has not found, and the same clue twice', () => {
    const s = playRight();
    const early = { ...s, clues: ['k1', 'k2'] };
    expect(accuse(mini, early, 'ben', ['k1', 'k3']).verdict).toBe(
      'unknown_clue',
    );
    expect(() => accuse(mini, s, 'ben', ['k1', 'k1'])).toThrow(StoryRuleError);
    expect(() => accuse(mini, s, 'ben', ['k1'])).toThrow(StoryRuleError);
    expect(() => accuse(mini, s, 'nobody' as never, ['k1', 'k2'])).toThrow(
      StoryRuleError,
    );
  });

  it('the closing sentence solves the case when finished right', () => {
    const board = accuse(mini, playRight(), 'ben', ['k1', 'k2']).state;
    expect(currentQuestion(mini, board)?.id).toBe('closing');
    const wrong = answer(mini, board, 'b');
    expect(wrong.correct).toBe(false);
    expect(wrong.state.phase).toBe('closing');
    const done = answer(mini, wrong.state, 'a');
    expect(done.state.phase).toBe('solved');
  });
});

describe('story.logic: stars and endings', () => {
  const withErrors = (mistakes: number, hints = 0, misses = 0) => ({
    ...newState(),
    mistakes,
    hints,
    accuseMisses: misses,
  });

  it('three stars for a clean case, fewer as errors pile up', () => {
    expect(starsFor(withErrors(0))).toBe(3);
    expect(starsFor(withErrors(2))).toBe(3);
    expect(starsFor(withErrors(3))).toBe(2);
    expect(starsFor(withErrors(6))).toBe(2);
    expect(starsFor(withErrors(7))).toBe(1);
  });

  it('hints and accusation misses count as errors too', () => {
    expect(starsFor(withErrors(0, 3))).toBe(2);
    expect(starsFor(withErrors(0, 0, 2))).toBe(2);
    expect(starsFor(withErrors(1, 3, 2))).toBe(1);
  });

  it('picks the ending of the stars earned, with the rapport epilogue for a liked witness', () => {
    const liked = { ...withErrors(0), rapport: { cora: 2 } };
    const e = endingFor(mini, liked);
    expect(e.stars).toBe(3);
    expect(e.text).toBe('Great.');
    expect(e.epilogue?.text).toBe('Cora waves.');
    const cold = endingFor(mini, withErrors(8));
    expect(cold.stars).toBe(1);
    expect(cold.epilogue).toBeNull();
  });
});

describe('story.logic: what the learner is sent', () => {
  it('never carries an answer key, a clue id or the culprit', () => {
    const view = publicView(mini, newState(), 'user-7');
    const text = JSON.stringify(view);
    for (const secret of [
      'correctId',
      'clueId',
      'wrongReplies',
      'culpritId',
      'proofs',
      'textVi":"vi:Hello',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(view.question?.id).toBe('s1-q1');
    expect(view.question?.options.map((o) => o.id).sort()).toEqual([
      'a',
      'b',
      'c',
    ]);
    for (const o of view.question!.options) {
      expect(Object.keys(o).sort()).toEqual(['id', 'text']);
    }
  });

  it('shows the clues found so far, in English only until a hint', () => {
    const s = answer(mini, newState(), 'a').state;
    const view = publicView(mini, s, 'user-7');
    expect(view.clues.map((c) => c.id)).toEqual(['k1']);
    expect(view.clues[0].text).toBe('Only Ben has a key.');
  });

  it('shuffles options the same way every time for the same learner and question', () => {
    const q = mini.steps[0].questions[0];
    const a = orderedOptions(q, 'user-7').map((o) => o.id);
    const b = orderedOptions(q, 'user-7').map((o) => o.id);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual(['a', 'b', 'c']);
    const orders = new Set(
      ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'].map((u) =>
        orderedOptions(q, u)
          .map((o) => o.id)
          .join(''),
      ),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it('hides the struck options', () => {
    const s = answer(mini, newState(), 'b').state;
    const view = publicView(mini, s, 'user-7');
    expect(view.question?.options.map((o) => o.id)).not.toContain('b');
  });

  it('on the board it offers suspects and the found clues, and no question', () => {
    const view = publicView(mini, playRight(), 'user-7');
    expect(view.phase).toBe('accuse');
    expect(view.question).toBeNull();
    expect(view.suspects.map((x) => x.id)).toEqual(['ben', 'cora', 'victor']);
    expect(view.clues.length).toBeGreaterThan(0);
  });
});

describe('story.logic: checking a case before it is published', () => {
  it('accepts a sound case', () => {
    expect(validateCase(mini)).toEqual([]);
  });

  it('finds a clue nobody can earn', () => {
    const broken = {
      ...mini,
      clues: [...mini.clues, { id: 'lost', text: 'x', textVi: 'x' }],
    };
    expect(validateCase(broken)).toContain('clue lost can never be earned');
  });

  it('finds a proof that names a clue that does not exist', () => {
    const broken = { ...mini, proofs: [['k1', 'nope']] as [string, string][] };
    expect(validateCase(broken).join('|')).toContain('nope');
  });

  it('finds a correct option that is not in the question', () => {
    const steps = structuredClone(mini.steps);
    steps[0].questions[0].correctId = 'zzz';
    expect(validateCase({ ...mini, steps }).join('|')).toContain('s1-q1');
  });

  it('finds a culprit that is not a suspect', () => {
    expect(
      validateCase({ ...mini, culpritId: 'nobody' as never }).join('|'),
    ).toContain('culprit');
  });

  it('finds duplicate ids', () => {
    const steps = structuredClone(mini.steps);
    steps[1].questions[0].id = 's1-q1';
    expect(validateCase({ ...mini, steps }).join('|')).toContain('duplicate');
  });

  it('finds a proof the learner could never hold', () => {
    const broken = {
      ...mini,
      clues: [
        ...mini.clues,
        { id: 'z9', text: 'x', textVi: 'x', strong: true },
      ],
      proofs: [['k1', 'z9']] as [string, string][],
    };
    expect(validateCase(broken).join('|')).toContain('z9');
  });

  it('wants three endings, one per star count', () => {
    expect(
      validateCase({ ...mini, endings: mini.endings.slice(0, 2) }).join('|'),
    ).toContain('ending');
  });

  it('wants every option to have a different text in its question', () => {
    const steps = structuredClone(mini.steps);
    steps[0].questions[0].options[1].text =
      steps[0].questions[0].options[0].text;
    expect(validateCase({ ...mini, steps }).join('|')).toContain('s1-q1');
  });
});

describe('story.logic: scenes where the choices are things on the page', () => {
  const search: StoryCase = {
    ...mini,
    steps: [
      {
        id: 'k1s',
        kind: 'search',
        place: 'kitchen',
        title: 'Kitchen',
        lines: [line('k1s-l1', 'narrator', 'Look around.')],
        items: [
          { id: 'key', label: 'key' },
          { id: 'mitts', label: 'oven mitts' },
          { id: 'pin', label: 'rolling pin' },
        ],
        questions: [
          {
            id: 'k1s-q1',
            prompt: 'Find what opens a door.',
            promptVi: 'Tìm thứ mở cửa.',
            options: [],
            correctId: 'key',
            clueId: 'k1',
          },
          {
            id: 'k1s-q2',
            prompt: 'Find what you wear to hold a hot tray.',
            promptVi: 'Tìm thứ đeo để cầm khay nóng.',
            options: [],
            from: ['mitts', 'pin'],
            correctId: 'mitts',
          },
        ],
      },
    ],
    rapportBonus: [],
    clues: mini.clues.filter((x) => x.id === 'k1'),
    proofs: [['k1', 'k1']],
  };

  it('takes the options from the items of the step, or from the ones a question names', () => {
    const first = currentQuestion(search, newState())!;
    expect(first.options.map((o) => o.id)).toEqual(['key', 'mitts', 'pin']);
    const second = currentQuestion(
      search,
      answer(search, newState(), 'key').state,
    )!;
    expect(second.options.map((o) => o.id)).toEqual(['mitts', 'pin']);
  });

  it('keeps things where they are drawn instead of shuffling them', () => {
    for (const user of ['u1', 'u2', 'u3', 'u4']) {
      const view = publicView(search, newState(), user);
      expect(view.question?.options.map((o) => o.id)).toEqual([
        'key',
        'mitts',
        'pin',
      ]);
    }
  });

  it('plays like any question', () => {
    const wrong = answer(search, newState(), 'pin');
    expect(wrong.correct).toBe(false);
    const right = answer(search, wrong.state, 'key');
    expect(right.clueIds).toEqual(['k1']);
  });

  it('is checked: an item a question names must exist', () => {
    const broken = structuredClone(search);
    broken.steps[0].questions[1].from = ['mitts', 'ghost'];
    expect(validateCase(broken).join('|')).toContain('ghost');
  });
});

describe('story.logic: what a liked suspect lets slip', () => {
  it('returns the line with the bonus clue, and only then', () => {
    let s = answer(mini, newState(), 'a').state;
    s = answer(mini, s, 'a').state;
    s = answer(mini, s, 'a').state;
    s = answer(mini, s, 'a').state;
    const last = answer(mini, s, 'a');
    expect(last.clueIds).toContain('b1');
    expect(last.bonusLine?.text).toBe('One more thing.');
    const earlier = answer(mini, answer(mini, newState(), 'a').state, 'a');
    expect(earlier.bonusLine).toBeNull();
  });
});
