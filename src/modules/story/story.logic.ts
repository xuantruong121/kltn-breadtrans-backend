/**
 * Thám Tử Bánh Mì: the rules that play a case (story.types.ts) for one
 * learner. Pure: no I/O, so every rule can be tested. The service loads the
 * saved state, asks these functions, and stores the answer.
 *
 * A case runs in phases: `investigate` (the steps, question by question),
 * `accuse` (the clue board), `closing` (one last sentence to finish) and
 * `solved`. A wrong answer costs a mistake and strikes that option out; the
 * question stays open until the right one is picked. Nothing the learner is
 * sent (publicView) carries an answer key.
 */
import { hashSeed, seededRng } from '../dungeon/dungeon.logic';
import type {
  StoryCase,
  StoryClue,
  StoryLine,
  StoryOption,
  StepKind,
  StoryQuestion,
  StoryStep,
  SuspectId,
} from './story.types';

export const MAX_HINTS = 3;
/** Errors (mistakes, hints, twice the accusation misses) up to each star. */
export const THREE_STARS_MAX_ERRORS = 2;
export const TWO_STARS_MAX_ERRORS = 6;
/** The Bánh Mì paid once, for the first time a case is solved. */
export const REWARD_BY_STARS: Record<1 | 2 | 3, number> = {
  1: 20,
  2: 40,
  3: 60,
};

export type StoryPhase = 'investigate' | 'accuse' | 'closing' | 'solved';

export interface StoryState {
  phase: StoryPhase;
  /** Index of the step being played, then the question within it. */
  step: number;
  question: number;
  /** Clue ids found, in the order they were found. */
  clues: string[];
  /** How much each suspect likes the learner. */
  rapport: Record<string, number>;
  mistakes: number;
  hints: number;
  /** Options already tried wrong, or struck out by a hint, per question id. */
  struck: Record<string, string[]>;
  /** Questions a hint was already used on. */
  hinted: string[];
  accuseMisses: number;
}

export class StoryRuleError extends Error {}

export function newState(): StoryState {
  return {
    phase: 'investigate',
    step: 0,
    question: 0,
    clues: [],
    rapport: {},
    mistakes: 0,
    hints: 0,
    struck: {},
    hinted: [],
    accuseMisses: 0,
  };
}

/** What a saved state looks like after a bad write or an older shape; null if unusable. */
export function parseState(raw: unknown): StoryState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<StoryState>;
  const phases = ['investigate', 'accuse', 'closing', 'solved'];
  if (
    typeof r.phase !== 'string' ||
    !phases.includes(r.phase) ||
    typeof r.step !== 'number' ||
    typeof r.question !== 'number' ||
    !Array.isArray(r.clues)
  ) {
    return null;
  }
  const base = newState();
  return {
    ...base,
    ...r,
    rapport: { ...(r.rapport ?? {}) },
    struck: { ...(r.struck ?? {}) },
    hinted: [...(r.hinted ?? [])],
  };
}

/** The question with its options filled in from the step's items when it has none. */
export function withOptions(step: StoryStep, q: StoryQuestion): StoryQuestion {
  if (q.options.length > 0) return q;
  const pool = (step.items ?? []).filter(
    (i) => !q.from || q.from.includes(i.id),
  );
  return { ...q, options: pool.map((i) => ({ id: i.id, text: i.label })) };
}

/** The question waiting for an answer, or null on the board and when solved. */
export function currentQuestion(
  c: StoryCase,
  s: StoryState,
): StoryQuestion | null {
  if (s.phase === 'closing') return c.closing;
  if (s.phase !== 'investigate') return null;
  const step = c.steps[s.step];
  const q = step?.questions[s.question];
  return step && q ? withOptions(step, q) : null;
}

/** Scenes where the choices are things on the page keep their place; talk is shuffled. */
export const SHUFFLED_KINDS: StepKind[] = ['interrogate', 'listen'];

const bump = (rapport: Record<string, number>, who: string, by: number) => ({
  ...rapport,
  [who]: (rapport[who] ?? 0) + by,
});

const addClues = (have: string[], ids: (string | undefined)[]) => {
  const fresh: string[] = [];
  for (const id of ids) {
    if (id && !have.includes(id) && !fresh.includes(id)) fresh.push(id);
  }
  return { all: [...have, ...fresh], fresh };
};

export interface AnswerResult {
  state: StoryState;
  correct: boolean;
  /** What the other person says back. */
  reply: StoryLine | null;
  /** Clues earned by this answer, bonus clues included. */
  clueIds: string[];
  /** True when this answer finished a step (or the closing sentence). */
  stepDone: boolean;
  /** What a liked suspect let slip, when a bonus clue opened. */
  bonusLine: StoryLine | null;
}

export function answer(
  c: StoryCase,
  s: StoryState,
  optionId: string,
): AnswerResult {
  const q = currentQuestion(c, s);
  if (!q) throw new StoryRuleError('There is no question to answer now.');
  const option = q.options.find((o) => o.id === optionId);
  if (!option) throw new StoryRuleError('That option is not in this question.');
  if ((s.struck[q.id] ?? []).includes(optionId)) {
    throw new StoryRuleError('That option was already ruled out.');
  }

  // Being liked takes a good question asked well the first time: an answer
  // reached after a wrong try earns no extra liking, a rude one costs some.
  const firstTry = (s.struck[q.id] ?? []).length === 0;
  const liking =
    optionId === q.correctId && !firstTry ? 0 : (option.rapport ?? 0);
  const rapport = q.suspectId
    ? bump(s.rapport, q.suspectId, liking)
    : s.rapport;

  if (optionId !== q.correctId) {
    return {
      state: {
        ...s,
        rapport,
        mistakes: s.mistakes + 1,
        struck: { ...s.struck, [q.id]: [...(s.struck[q.id] ?? []), optionId] },
      },
      correct: false,
      reply: q.wrongReplies?.[optionId] ?? null,
      clueIds: [],
      stepDone: false,
      bonusLine: null,
    };
  }

  if (s.phase === 'closing') {
    return {
      state: { ...s, rapport, phase: 'solved' },
      correct: true,
      reply: q.reply ?? null,
      clueIds: [],
      stepDone: true,
      bonusLine: null,
    };
  }

  const earned = addClues(s.clues, [q.clueId]);
  let clues = earned.all;
  const clueIds = [...earned.fresh];
  let bonusLine: StoryLine | null = null;

  const step = c.steps[s.step];
  const lastQuestion = s.question + 1 >= step.questions.length;
  let next: Pick<StoryState, 'phase' | 'step' | 'question'>;
  if (!lastQuestion) {
    next = { phase: 'investigate', step: s.step, question: s.question + 1 };
  } else if (s.step + 1 < c.steps.length) {
    next = { phase: 'investigate', step: s.step + 1, question: 0 };
  } else {
    next = { phase: 'accuse', step: s.step, question: s.question };
  }

  if (lastQuestion) {
    // A suspect who likes the learner enough lets one more thing slip.
    const askedHere = new Set(
      step.questions.map((x) => x.suspectId).filter(Boolean),
    );
    for (const rule of c.rapportBonus) {
      if (
        askedHere.has(rule.suspectId) &&
        (rapport[rule.suspectId] ?? 0) >= rule.min
      ) {
        const bonus = addClues(clues, [rule.clueId]);
        clues = bonus.all;
        clueIds.push(...bonus.fresh);
        if (bonus.fresh.length > 0) bonusLine = rule.line;
      }
    }
  }

  return {
    state: { ...s, ...next, rapport, clues },
    correct: true,
    reply: q.reply ?? null,
    clueIds,
    stepDone: lastQuestion,
    bonusLine,
  };
}

export interface HintResult {
  state: StoryState;
  promptVi: string;
  /** Vietnamese for every line of the current step, in order. */
  linesVi: string[];
  /** The wrong option crossed out, or null when none could be. */
  struckOptionId: string | null;
}

export function hint(c: StoryCase, s: StoryState): HintResult {
  const q = currentQuestion(c, s);
  if (!q)
    throw new StoryRuleError('There is nothing to ask the pet about now.');
  const lines = s.phase === 'closing' ? [] : (c.steps[s.step]?.lines ?? []);
  const again = s.hinted.includes(q.id);
  if (!again && s.hints >= MAX_HINTS) {
    throw new StoryRuleError('No hints left in this case.');
  }
  let struckOptionId: string | null = null;
  let struck = s.struck;
  if (!again) {
    const left = q.options.filter(
      (o) => !(s.struck[q.id] ?? []).includes(o.id),
    );
    if (left.length > 2) {
      const wrong = left.filter((o) => o.id !== q.correctId);
      // The same learner gets the same strike on the same question.
      const pick =
        wrong[
          Math.floor(
            seededRng(hashSeed(`hint:${c.id}:${q.id}`))() * wrong.length,
          )
        ];
      struckOptionId = pick.id;
      struck = { ...s.struck, [q.id]: [...(s.struck[q.id] ?? []), pick.id] };
    }
  }
  return {
    state: again
      ? s
      : { ...s, hints: s.hints + 1, hinted: [...s.hinted, q.id], struck },
    promptVi: q.promptVi,
    linesVi: lines.map((l) => l.textVi),
    struckOptionId,
  };
}

export type Verdict = 'ok' | 'culprit' | 'proof' | 'unknown_clue';

export interface AccuseResult {
  state: StoryState;
  verdict: Verdict;
}

const samePair = (a: [string, string], b: string[]) =>
  (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);

export function accuse(
  c: StoryCase,
  s: StoryState,
  culpritId: SuspectId,
  clueIds: string[],
): AccuseResult {
  if (s.phase !== 'accuse') {
    throw new StoryRuleError('The clue board is not open yet.');
  }
  if (!c.suspects.some((x) => x.id === culpritId)) {
    throw new StoryRuleError('That is not one of the suspects.');
  }
  if (clueIds.length !== 2 || clueIds[0] === clueIds[1]) {
    throw new StoryRuleError('Pick two different clues.');
  }
  if (!clueIds.every((id) => c.clues.some((x) => x.id === id))) {
    throw new StoryRuleError('That clue is not in this case.');
  }
  if (!clueIds.every((id) => s.clues.includes(id))) {
    return { state: s, verdict: 'unknown_clue' };
  }
  const miss = (verdict: Verdict): AccuseResult => ({
    state: { ...s, accuseMisses: s.accuseMisses + 1 },
    verdict,
  });
  if (culpritId !== c.culpritId) return miss('culprit');
  if (!c.proofs.some((p) => samePair(p, clueIds))) return miss('proof');
  return { state: { ...s, phase: 'closing' }, verdict: 'ok' };
}

export function errorsOf(s: StoryState): number {
  return s.mistakes + s.hints + s.accuseMisses * 2;
}

export function starsFor(s: StoryState): 1 | 2 | 3 {
  const e = errorsOf(s);
  if (e <= THREE_STARS_MAX_ERRORS) return 3;
  if (e <= TWO_STARS_MAX_ERRORS) return 2;
  return 1;
}

export function endingFor(c: StoryCase, s: StoryState) {
  const stars = starsFor(s);
  const ending = c.endings.find((e) => e.stars === stars) ?? c.endings[0];
  const liked = c.rapportBonus.some(
    (r) => (s.rapport[r.suspectId] ?? 0) >= r.min,
  );
  return {
    stars,
    text: ending.text,
    textVi: ending.textVi,
    epilogue: liked ? c.rapportEpilogue : null,
  };
}

/** The options in an order that is the same for one learner and different between learners. */
export function orderedOptions(
  q: StoryQuestion,
  seedKey: string,
  shuffle = true,
): StoryOption[] {
  if (!shuffle) return [...q.options];
  const rng = seededRng(hashSeed(`${seedKey}:${q.id}`));
  const out = [...q.options];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ------------------------------------------------------------ what is sent

export interface PublicLine {
  id: string;
  speaker: string;
  text: string;
}

export interface PublicView {
  caseId: string;
  title: string;
  phase: StoryPhase;
  step: {
    id: string;
    kind: string;
    place: string;
    title: string;
    index: number;
    count: number;
    lines: PublicLine[];
    items: { id: string; label: string }[];
  } | null;
  question: {
    id: string;
    prompt: string;
    options: { id: string; text: string }[];
  } | null;
  clues: Pick<StoryClue, 'id' | 'text' | 'textVi'>[];
  suspects: { id: string; name: string; role: string; roleVi: string }[];
  rapport: Record<string, number>;
  hintsLeft: number;
  mistakes: number;
  hintsUsed: number;
  /** Whether this question was already hinted (so a second hint is free). */
  hinted: boolean;
}

const publicLine = (l: StoryLine): PublicLine => ({
  id: l.id,
  speaker: l.speaker,
  text: l.text,
});

export function publicView(
  c: StoryCase,
  s: StoryState,
  seedKey: string,
): PublicView {
  const q = currentQuestion(c, s);
  const step = s.phase === 'investigate' ? c.steps[s.step] : null;
  const struck = q ? (s.struck[q.id] ?? []) : [];
  return {
    caseId: c.id,
    title: c.title,
    phase: s.phase,
    step: step
      ? {
          id: step.id,
          kind: step.kind,
          place: step.place,
          title: step.title,
          index: s.step,
          count: c.steps.length,
          lines: step.lines.map(publicLine),
          items: step.items ?? [],
        }
      : null,
    question: q
      ? {
          id: q.id,
          prompt: q.prompt,
          options: orderedOptions(
            q,
            seedKey,
            s.phase === 'closing' || SHUFFLED_KINDS.includes(step!.kind),
          )
            .filter((o) => !struck.includes(o.id))
            .map((o) => ({ id: o.id, text: o.text })),
        }
      : null,
    clues: s.clues
      .map((id) => c.clues.find((x) => x.id === id))
      .filter((x): x is StoryClue => !!x)
      .map((x) => ({ id: x.id, text: x.text, textVi: x.textVi })),
    suspects: c.suspects.map((x) => ({
      id: x.id,
      name: x.name,
      role: x.role,
      roleVi: x.roleVi,
    })),
    rapport: s.rapport,
    hintsLeft: Math.max(0, MAX_HINTS - s.hints),
    mistakes: s.mistakes,
    hintsUsed: s.hints,
    hinted: q ? s.hinted.includes(q.id) : false,
  };
}

// ------------------------------------------------------ checking a case

/** Everything wrong with a case, as sentences; empty when it can be published. */
export function validateCase(c: StoryCase): string[] {
  const problems: string[] = [];
  const questions: StoryQuestion[] = [
    ...c.steps.flatMap((s) => s.questions.map((q) => withOptions(s, q))),
    c.closing,
  ];
  if (c.introVi.length === 0) problems.push('the case has no opening panels');
  for (const st of c.steps) {
    const itemIds = (st.items ?? []).map((i) => i.id);
    if (new Set(itemIds).size !== itemIds.length) {
      problems.push(`step ${st.id} has two items with one id`);
    }
    for (const q of st.questions) {
      for (const id of q.from ?? []) {
        if (!itemIds.includes(id)) {
          problems.push(
            `question ${q.id} takes item ${id} that is not in step ${st.id}`,
          );
        }
      }
    }
  }

  const seen = new Set<string>();
  const dup = (kind: string, id: string) => {
    if (seen.has(`${kind}:${id}`)) problems.push(`duplicate ${kind} id ${id}`);
    seen.add(`${kind}:${id}`);
  };
  c.steps.forEach((s) => dup('step', s.id));
  questions.forEach((q) => dup('question', q.id));
  c.clues.forEach((x) => dup('clue', x.id));
  c.steps.forEach((s) => s.lines.forEach((l) => dup('line', l.id)));

  for (const q of questions) {
    const ids = q.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length) {
      problems.push(`question ${q.id} has two options with one id`);
    }
    if (!ids.includes(q.correctId)) {
      problems.push(`question ${q.id} has no option ${q.correctId}`);
    }
    const texts = q.options.map((o) => o.text.trim().toLowerCase());
    if (new Set(texts).size !== texts.length) {
      problems.push(`question ${q.id} has two options with the same text`);
    }
    if (q.options.length < 2) {
      problems.push(`question ${q.id} needs at least two options`);
    }
    for (const wrong of Object.keys(q.wrongReplies ?? {})) {
      if (!ids.includes(wrong) || wrong === q.correctId) {
        problems.push(
          `question ${q.id} has a reply for ${wrong}, not a wrong option`,
        );
      }
    }
  }

  const clueIds = new Set(c.clues.map((x) => x.id));
  const earnable = new Set<string>();
  for (const q of questions) {
    if (q.clueId) {
      if (!clueIds.has(q.clueId))
        problems.push(`question ${q.id} gives unknown clue ${q.clueId}`);
      earnable.add(q.clueId);
    }
  }
  for (const r of c.rapportBonus) {
    if (!clueIds.has(r.clueId))
      problems.push(`rapport bonus gives unknown clue ${r.clueId}`);
    earnable.add(r.clueId);
  }
  for (const x of c.clues) {
    if (!earnable.has(x.id)) problems.push(`clue ${x.id} can never be earned`);
  }

  if (!c.suspects.some((x) => x.id === c.culpritId)) {
    problems.push(`culprit ${c.culpritId} is not a suspect`);
  }
  if (c.proofs.length === 0) problems.push('there is no proof of the culprit');
  for (const p of c.proofs) {
    for (const id of p) {
      if (!clueIds.has(id)) problems.push(`proof names unknown clue ${id}`);
      else if (!earnable.has(id))
        problems.push(`proof needs clue ${id} that can never be earned`);
    }
    if (p[0] === p[1]) problems.push(`proof ${p[0]} repeats a clue`);
  }

  const stars = c.endings.map((e) => e.stars).sort();
  if (stars.join() !== '1,2,3') {
    problems.push('there must be one ending for each of 1, 2 and 3 stars');
  }
  if (c.words.length === 0) problems.push('the notebook has no words');
  return problems;
}
