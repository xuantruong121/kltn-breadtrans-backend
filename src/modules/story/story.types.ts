/**
 * Thám Tử Bánh Mì: the shape of a case. A case is data written in code (see
 * cases/case-01.ts); story.logic.ts plays it. The server holds the answer keys,
 * so none of the "correct" or "clue" fields below ever leave the backend.
 */

export type StoryLevel = 'STARTER' | 'BASIC' | 'INTERMEDIATE' | 'ADVANCED';

export type SpeakerId = 'hana' | 'ben' | 'cora' | 'victor' | 'narrator';

export type StoryPlace =
  'counter' | 'phone' | 'kitchen' | 'desk' | 'back-door' | 'office';

/** One thing a character says. The audio file is `${caseId}/${id}.mp3`. */
export interface StoryLine {
  id: string;
  speaker: SpeakerId;
  text: string;
  textVi: string;
}

export interface StoryOption {
  id: string;
  /** What the learner reads, in English. */
  text: string;
  /** Moves the suspect's liking of the learner (polite +1, rude -1). */
  rapport?: number;
}

export interface StoryQuestion {
  id: string;
  prompt: string;
  promptVi: string;
  /**
   * The choices. Left empty in a search or reading step, the options are the
   * step's items (only those named in `from`, when given).
   */
  options: StoryOption[];
  from?: string[];
  correctId: string;
  /** What the other person says back when the learner picks the right option. */
  reply?: StoryLine;
  /** What they say when a given wrong option is picked. */
  wrongReplies?: Record<string, StoryLine>;
  /** A clue earned by answering this question. */
  clueId?: string;
  /** Whose liking the options' rapport moves. */
  suspectId?: SuspectId;
}

export type SuspectId = 'ben' | 'cora' | 'victor';

export type StepKind = 'interrogate' | 'listen' | 'search' | 'read';

export interface StoryStep {
  id: string;
  kind: StepKind;
  place: StoryPlace;
  title: string;
  /** Spoken or shown first: the suspect's greeting, the voicemail, the letter. */
  lines: StoryLine[];
  /** What can be tapped: objects in a search scene, sentences of a document. */
  items?: { id: string; label: string }[];
  questions: StoryQuestion[];
}

export interface StoryClue {
  id: string;
  /** In English, as the learner will read it on the board. */
  text: string;
  textVi: string;
  /** A clue that can prove the culprit. The rest are context or red herrings. */
  strong?: boolean;
}

export interface StoryWord {
  en: string;
  vi: string;
}

export interface StorySuspect {
  id: SuspectId;
  name: string;
  role: string;
  roleVi: string;
}

export interface StoryEnding {
  stars: 1 | 2 | 3;
  text: string;
  textVi: string;
}

export interface StoryCase {
  id: string;
  title: string;
  titleVi: string;
  level: StoryLevel;
  blurbVi: string;
  /** The opening panels, in Vietnamese, before the first scene. */
  introVi: string[];
  suspects: StorySuspect[];
  steps: StoryStep[];
  clues: StoryClue[];
  /** Strong clues that are bonus: given when a suspect likes the learner enough. */
  rapportBonus: {
    suspectId: SuspectId;
    min: number;
    clueId: string;
    /** What the suspect lets slip, shown with the clue. */
    line: StoryLine;
  }[];
  culpritId: SuspectId;
  /** Any one of these pairs of clues proves it. */
  proofs: [string, string][];
  /** After the right accusation, one last sentence to finish. */
  closing: StoryQuestion;
  endings: StoryEnding[];
  /** Added to the ending when the suspect that confessed liked the learner. */
  rapportEpilogue: { text: string; textVi: string };
  words: StoryWord[];
}
