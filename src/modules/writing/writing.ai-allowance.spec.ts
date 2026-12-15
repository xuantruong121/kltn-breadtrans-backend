import { ConflictException, HttpException } from '@nestjs/common';
import { QuizType, TopicCategory } from '@prisma/client';
import { WritingService } from './writing.service';

/**
 * The daily AI grading is taken by the service, after it is known that the
 * answer is not an earlier one sent again, and under a lock per attempt so two
 * requests of one attempt grade once (owner 2026-12-15).
 */
describe('Writing AI allowance', () => {
  const ATTEMPT = '55555555-5555-4555-8555-555555555555';
  const quiz = {
    id: 24,
    title: 'Email practice',
    description: 'Write a response to the email.',
    type: QuizType.WRITING_EMAIL,
    isPremiumContent: false,
    practiceTopic: { category: TopicCategory.WRITING_PART2 },
    questions: [
      { id: 240, content: { prompt: 'Canonical prompt', taskType: 'EMAIL' } },
    ],
  };
  const stored = {
    id: 700,
    score: 4,
    aiFeedback: JSON.stringify({
      score: 4,
      maxScore: 4,
      feedback: 'Đã lưu',
      suggestions: [],
    }),
    results: [{ questionId: 240 }],
  };

  const submissionCreate = jest.fn();
  const submissionFindUnique = jest.fn();
  const prisma = {
    quiz: { findUnique: jest.fn().mockResolvedValue(quiz) },
    toeicWritingSetItem: { findMany: jest.fn().mockResolvedValue([]) },
    submission: { findUnique: submissionFindUnique, create: submissionCreate },
    result: { findMany: jest.fn().mockResolvedValue([]) },
    userQuizReward: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    learningActivity: { create: jest.fn().mockResolvedValue({ id: 601 }) },
    $transaction: jest.fn((callback: (tx: any) => unknown) =>
      callback({
        submission: { create: submissionCreate },
        learningActivity: { create: jest.fn().mockResolvedValue({ id: 601 }) },
      }),
    ),
  };
  const ai = {
    evaluateWritingPart2: jest.fn(),
    evaluateWritingPart3: jest.fn(),
  };
  const graded = { score: 3, feedback: 'Tốt', suggestions: ['Thêm chi tiết'] };

  /** `used` is what the day's counter reads after this learner's increment. */
  function setup(options: { used?: number; lockHeld?: boolean } = {}) {
    const redis = {
      incr: jest.fn().mockResolvedValue(options.used ?? 1),
      expire: jest.fn(),
      decr: jest.fn(),
      set: jest.fn().mockResolvedValue(options.lockHeld ? null : 'OK'),
      del: jest.fn(),
    };
    const subscriptions = { planCodeFor: jest.fn().mockResolvedValue('FREE') };
    const service = new WritingService(
      prisma as any,
      ai as any,
      undefined,
      { emit: jest.fn() } as any,
      undefined,
      subscriptions as any,
      redis as any,
    );
    const submit = (role?: 'ADMIN') =>
      service.submitWritingPart2(quiz.id, 7, 'My response', role, ATTEMPT);
    return { redis, submit };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    submissionFindUnique.mockResolvedValue(null);
    submissionCreate.mockResolvedValue({ id: 501 });
    ai.evaluateWritingPart2.mockResolvedValue(graded);
  });

  it('takes one grading for an answer that is graded, and keeps it', async () => {
    const { redis, submit } = setup({ used: 1 });

    await submit();

    expect(redis.incr).toHaveBeenCalledTimes(1);
    expect(redis.incr).toHaveBeenCalledWith(
      expect.stringMatching(/^ai_quota:7:/),
    );
    expect(redis.decr).not.toHaveBeenCalled();
  });

  it('takes nothing for an answer sent again, even with none left', async () => {
    submissionFindUnique.mockResolvedValue(stored);
    const { redis, submit } = setup({ used: 11 });

    const result = await submit();

    expect(result).toMatchObject({ submissionId: 700, score: 4 });
    expect(redis.incr).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(ai.evaluateWritingPart2).not.toHaveBeenCalled();
  });

  it('refuses a new answer with none left and puts the count back', async () => {
    const { redis, submit } = setup({ used: 11 });

    await expect(submit()).rejects.toMatchObject({
      response: { error: 'AI_QUOTA_EXHAUSTED', planCode: 'FREE' },
    });
    await expect(submit()).rejects.toBeInstanceOf(HttpException);

    expect(redis.decr).toHaveBeenCalledTimes(2);
    expect(ai.evaluateWritingPart2).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledTimes(2);
  });

  it('gives the grading back and frees the lock when grading fails', async () => {
    ai.evaluateWritingPart2.mockRejectedValue(new Error('provider down'));
    const { redis, submit } = setup({ used: 3 });

    await expect(submit()).rejects.toThrow(
      'Dịch vụ chấm bài hiện không khả dụng',
    );

    expect(redis.decr).toHaveBeenCalledTimes(1);
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  it('answers 409, takes nothing and grades nothing while another request of the attempt is grading', async () => {
    const { redis, submit } = setup({ lockHeld: true });

    await expect(submit()).rejects.toBeInstanceOf(ConflictException);
    // The page tells this 409 from other ones and waits for the result.
    await expect(submit()).rejects.toMatchObject({
      response: { statusCode: 409, error: 'ATTEMPT_IN_PROGRESS' },
    });

    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining(ATTEMPT),
      expect.any(String),
      'EX',
      expect.any(Number),
      'NX',
    );
    expect(redis.incr).not.toHaveBeenCalled();
    expect(ai.evaluateWritingPart2).not.toHaveBeenCalled();
    // The lock is not ours: it is left to its owner.
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('returns the grade the other request just stored, without taking one', async () => {
    submissionFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(stored);
    const { redis, submit } = setup({ used: 1 });

    const result = await submit();

    expect(result).toMatchObject({ submissionId: 700 });
    expect(redis.incr).not.toHaveBeenCalled();
    expect(ai.evaluateWritingPart2).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  it('counts nothing for an admin', async () => {
    const { redis, submit } = setup({ used: 99 });

    await submit('ADMIN');

    expect(redis.incr).not.toHaveBeenCalled();
    expect(redis.decr).not.toHaveBeenCalled();
  });

  it('takes one grading for a picture or e-mail answer on the practice route too', async () => {
    const { redis } = setup({ used: 1 });
    const service = new WritingService(
      prisma as any,
      ai as any,
      undefined,
      { emit: jest.fn() } as any,
      undefined,
      { planCodeFor: jest.fn().mockResolvedValue('FREE') } as any,
      redis as any,
    );

    await service.submitWriting(quiz.id, 7, 'My response', undefined, ATTEMPT);

    expect(redis.incr).toHaveBeenCalledTimes(1);
    expect(redis.decr).not.toHaveBeenCalled();
  });
});
