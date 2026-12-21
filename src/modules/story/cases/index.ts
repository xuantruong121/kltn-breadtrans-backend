import type { StoryCase } from '../story.types';
import { CASE_01 } from './case-01';

/** Every published case, in the order they are shown. Add a case by adding its file here. */
export const CASES: StoryCase[] = [CASE_01];

export const getCase = (id: string): StoryCase | undefined =>
  CASES.find((c) => c.id === id);
