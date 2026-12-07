import {
  DAILY_PRONUNCIATION_CREDIT,
  quizCreditScope,
  speakingCreditScope,
  WEEKLY_EXERCISE_CREDIT,
} from './quest-credit.logic';

describe('quest credit scopes', () => {
  it('a quiz is one exercise; a picture is its own exercise', () => {
    expect(quizCreditScope(12)).toBe('QUIZ:12');
    expect(quizCreditScope(12, null)).toBe('QUIZ:12');
    expect(quizCreditScope(12, undefined)).toBe('QUIZ:12');
    expect(quizCreditScope(12, 7)).toBe('QUIZ:12:Q:7');
    expect(quizCreditScope(12, 7)).not.toBe(quizCreditScope(12, 8));
  });

  it('a speaking exercise never shares a scope with a quiz', () => {
    expect(speakingCreditScope(12)).toBe('SPEAKING:12');
    expect(speakingCreditScope(12)).not.toBe(quizCreditScope(12));
  });

  it('the two kinds stay apart', () => {
    expect(WEEKLY_EXERCISE_CREDIT).not.toBe(DAILY_PRONUNCIATION_CREDIT);
  });
});
