import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { AI_GRADING_UNUSED } from '../guards/ai-rate-limit.guard';
import { AiGradingRefundInterceptor } from './ai-grading-refund.interceptor';

describe('AiGradingRefundInterceptor', () => {
  const run = (request: object, handle: CallHandler['handle']) =>
    lastValueFrom(
      new AiGradingRefundInterceptor().intercept(
        {
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext,
        { handle },
      ),
    );

  it('gives the grading back once and keeps the error when the request fails', async () => {
    const giveBack = jest.fn().mockResolvedValue(undefined);
    const failure = new Error('provider down');

    await expect(
      run({ giveBackAiGrading: giveBack }, () => throwError(() => failure)),
    ).rejects.toBe(failure);

    expect(giveBack).toHaveBeenCalledTimes(1);
  });

  it('keeps the grading taken when the answer was graded', async () => {
    const giveBack = jest.fn();

    await expect(
      run({ giveBackAiGrading: giveBack }, () => of({ score: 4 })),
    ).resolves.toEqual({ score: 4 });

    expect(giveBack).not.toHaveBeenCalled();
  });

  it('gives it back when the answer is an earlier grade sent again', async () => {
    const giveBack = jest.fn().mockResolvedValue(undefined);
    const replay = { score: 4, [AI_GRADING_UNUSED]: true };

    await expect(
      run({ giveBackAiGrading: giveBack }, () => of(replay)),
    ).resolves.toBe(replay);

    expect(giveBack).toHaveBeenCalledTimes(1);
  });

  it('sees an earlier grade through the response wrapper', async () => {
    const giveBack = jest.fn().mockResolvedValue(undefined);
    const wrapped = {
      statusCode: 201,
      message: 'ok',
      data: { score: 4, [AI_GRADING_UNUSED]: true },
    };

    await run({ giveBackAiGrading: giveBack }, () => of(wrapped));

    expect(giveBack).toHaveBeenCalledTimes(1);
  });

  it('still reports the grading error when giving back fails', async () => {
    const failure = new Error('provider down');

    await expect(
      run(
        {
          giveBackAiGrading: jest.fn().mockRejectedValue(new Error('redis')),
        },
        () => throwError(() => failure),
      ),
    ).rejects.toBe(failure);
  });

  it('does nothing on a route that took no grading', async () => {
    const failure = new Error('not found');

    await expect(run({}, () => throwError(() => failure))).rejects.toBe(
      failure,
    );
    await expect(run({}, () => of(undefined))).resolves.toBeUndefined();
  });
});
