import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';

import type { AiGradedRequest } from '../guards/ai-rate-limit.guard';

/**
 * AiRateLimitGuard takes a grading before the handler runs. It goes back when
 * the request fails (provider down, out of quota, answer refused), owner
 * 2026-12-15. Writing answers do not use the guard: WritingService takes the
 * grading itself, after it knows the answer is not an earlier one.
 */
@Injectable()
export class AiGradingRefundInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AiGradingRefundInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AiGradedRequest>();
    return next
      .handle()
      .pipe(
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
