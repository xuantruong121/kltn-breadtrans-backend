import {
  accuse,
  answer,
  currentQuestion,
  endingFor,
  newState,
  publicView,
  starsFor,
  validateCase,
} from '../story.logic';
import { CASES, getCase } from './index';

describe.each(CASES.map((c) => [c.id, c] as const))('case %s', (_id, c) => {
  it('passes the author checks', () => {
    expect(validateCase(c)).toEqual([]);
  });

  it('can be solved perfectly, with the three stars and the rapport epilogue', () => {
    let s = newState();
    while (s.phase === 'investigate') {
      s = answer(c, s, currentQuestion(c, s)!.correctId).state;
    }
    expect(s.phase).toBe('accuse');
    const strong = c.clues.filter((x) => x.strong).map((x) => x.id);
    const pair = strong.filter((id) => s.clues.includes(id)).slice(0, 2);
    const r = accuse(c, s, c.culpritId, pair);
    expect(r.verdict).toBe('ok');
    const done = answer(c, r.state, c.closing.correctId).state;
    expect(done.phase).toBe('solved');
    expect(starsFor(done)).toBe(3);
    const ending = endingFor(c, done);
    expect(ending.stars).toBe(3);
    expect(ending.epilogue).not.toBeNull();
  });

  it('cannot be solved by accusing a different suspect', () => {
    let s = newState();
    while (s.phase === 'investigate') {
      s = answer(c, s, currentQuestion(c, s)!.correctId).state;
    }
    const strong = c.clues.filter((x) => x.strong && s.clues.includes(x.id));
    for (const who of c.suspects.filter((x) => x.id !== c.culpritId)) {
      const r = accuse(c, s, who.id, [strong[0].id, strong[1].id]);
      expect(r.verdict).toBe('culprit');
    }
  });

  it('is playable with no bonus clue and still solvable', () => {
    // A learner who was rude to Cora: no bonus clue, still enough proof.
    let s = newState();
    while (s.phase === 'investigate') {
      const q = currentQuestion(c, s)!;
      const rude = q.options.find((o) => (o.rapport ?? 0) < 0);
      const pick = q.suspectId === 'cora' && rude ? rude.id : q.correctId;
      s =
        pick === q.correctId
          ? answer(c, s, pick).state
          : answer(c, answer(c, s, pick).state, q.correctId).state;
    }
    const strong = c.clues.filter((x) => x.strong && s.clues.includes(x.id));
    expect(strong.length).toBeGreaterThanOrEqual(2);
    expect(
      accuse(c, s, c.culpritId, [strong[0].id, strong[1].id]).verdict,
    ).toBe('ok');
  });

  it('sends no answer key in any scene', () => {
    let s = newState();
    const secrets = [
      '"correctId"',
      '"clueId"',
      '"proofs"',
      '"culpritId"',
      '"wrongReplies"',
    ];
    while (s.phase === 'investigate') {
      const view = JSON.stringify(publicView(c, s, 'user-1'));
      for (const x of secrets) expect(view).not.toContain(x);
      s = answer(c, s, currentQuestion(c, s)!.correctId).state;
    }
  });

  it('has Vietnamese for every line, prompt and clue', () => {
    const lines = [
      ...c.steps.flatMap((st) => st.lines),
      ...c.steps.flatMap((st) =>
        st.questions.flatMap((q) => [
          q.reply,
          ...Object.values(q.wrongReplies ?? {}),
        ]),
      ),
      c.closing.reply,
    ].filter(Boolean);
    for (const l of lines) expect(l!.textVi.trim()).not.toBe('');
    for (const q of [...c.steps.flatMap((st) => st.questions), c.closing]) {
      expect(q.promptVi.trim()).not.toBe('');
    }
    for (const x of c.clues) expect(x.textVi.trim()).not.toBe('');
  });
});

describe('the registry', () => {
  it('finds a case by id and not an unknown one', () => {
    expect(getCase('case-01')?.id).toBe('case-01');
    expect(getCase('nope')).toBeUndefined();
  });

  it('has no two cases with one id', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });
});
