import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';

import {
  AI_GRADING_UNUSED,
  type AiGradedRequest,
} from '../guards/ai-rate-limit.guard';

const isReusedGrade = (value: unknown) =>
  typeof value === 'object' && value !== null && AI_GRADING_UNUSED in value;

/** TransformInterceptor's `{ statusCode, message, data }` wrapper. */
const dataOf = (value: unknown) =>
  typeof value === 'object' && value !== null
    ? (value as { data?: unknown }).data
    : undefined;

/**
 * AiRateLimitGuard takes a grading before the handler runs. It goes back when
 * the request fails (provider down, out of quota, answer refused) or when the
 * handler answered with an earlier grade (owner 2026-12-15). Registered for
 * every route in AppModule, which puts it outside TransformInterceptor: it
 * sees the handler's result wrapped in `data`, or bare on a route that skips
 * the wrapper.
 */
@Injectable()
export class AiGradingRefundInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AiGradingRefundInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AiGradedRequest>();
    return next.handle().pipe(
      mergeMap(async (result: unknown) => {
        if (isReusedGrade(result) || isReusedGrade(dataOf(result)))
          await this.giveBack(request);
        return result;
      }),
      catchError((error: unknown) =>
        from(this.giveBack(request)).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
    );
  }

  /** At most once, and never in the way of the answer or its error. */
  private async giveBack(request: AiGradedRequest | undefined) {
    const giveBack = request?.giveBackAiGrading;
    if (!giveBack) return;
    delete request.giveBackAiGrading;
    try {
      await giveBack();
    } catch (error) {
      this.logger.warn(`Could not give an AI grading back: ${String(error)}`);
    }
  }
}
