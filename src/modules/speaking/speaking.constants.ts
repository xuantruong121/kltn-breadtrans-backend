export const SPEAKING_QUEUE_NAME = 'breadtrans-speaking-assessment';
export const SPEAKING_JOB_NAME = 'speaking-assessment-job';

export const SPEAKING_EVENTS_CHANNEL = 'breadtrans:speaking:events';
export const SPEAKING_COMPLETED_EVENT = 'speaking.completed';
export const SPEAKING_FAILED_EVENT = 'speaking.failed';
export const SPEAKING_SCORE_COMPLETED_EVENT = 'speaking.score.completed';
export const SPEAKING_SCORE_FAILED_EVENT = 'speaking.score.failed';
export const SPEAKING_FEEDBACK_COMPLETED_EVENT = 'speaking.feedback.completed';
export const SPEAKING_FEEDBACK_FAILED_EVENT = 'speaking.feedback.failed';
export const SPEAKING_REWARD_COMPLETED_EVENT = 'speaking.reward.completed';

export type SpeakingPipelineMode = 'bullmq' | 'legacy';

export function getSpeakingPipelineMode(): SpeakingPipelineMode {
  const mode = process.env.SPEAKING_PIPELINE_MODE || 'legacy';
  if (mode !== 'bullmq' && mode !== 'legacy') {
    throw new Error(
      `Invalid SPEAKING_PIPELINE_MODE "${mode}". Expected "bullmq" or "legacy".`,
    );
  }
  return mode;
}

export function isMissingStorageError(error: unknown): boolean {
  const candidate = error as {
    name?: string;
    code?: string | number;
    $metadata?: { httpStatusCode?: number };
    message?: string;
  };
  return (
    candidate?.name === 'NoSuchKey' ||
    candidate?.name === 'NotFound' ||
    candidate?.code === 'NoSuchKey' ||
    candidate?.code === 'NotFound' ||
    candidate?.code === 404 ||
    candidate?.$metadata?.httpStatusCode === 404 ||
    /specified key does not exist|no such key|not found/i.test(
      candidate?.message || '',
    )
  );
}

export interface SpeakingJobPayload {
  submissionId: number;
  traceId: string;
  kind?: 'SCORE' | 'FEEDBACK' | 'REWARD';
}

export interface SpeakingEventPayload {
  type:
    | typeof SPEAKING_COMPLETED_EVENT
    | typeof SPEAKING_FAILED_EVENT
    | typeof SPEAKING_SCORE_COMPLETED_EVENT
    | typeof SPEAKING_SCORE_FAILED_EVENT
    | typeof SPEAKING_FEEDBACK_COMPLETED_EVENT
    | typeof SPEAKING_FEEDBACK_FAILED_EVENT
    | typeof SPEAKING_REWARD_COMPLETED_EVENT;
  userId: number;
  submissionId: number;
  traceId: string;
}

export const getSpeakingJobId = (submissionId: number): string =>
  `speaking-assessment-${submissionId}`;
export const getSpeakingFeedbackJobId = (submissionId: number): string =>
  `speaking-feedback-${submissionId}`;
export const getSpeakingRewardJobId = (submissionId: number): string =>
  `speaking-reward-${submissionId}`;

export const LEASE_SAFETY_MARGIN_MS = 15000;
export const getLeaseTimeoutMs = (jobTimeoutMs: number = 45000): number =>
  jobTimeoutMs + LEASE_SAFETY_MARGIN_MS;

export interface SpeakingWorkerConfig {
  concurrency: number;
  rateLimitMax: number;
  rateLimitDurationMs: number;
  jobTimeoutMs: number;
}

export function getSpeakingWorkerConfig(): SpeakingWorkerConfig {
  const concurrencyRaw = parseInt(
    process.env.SPEAKING_WORKER_CONCURRENCY || '1',
    10,
  );
  const concurrency =
    Number.isInteger(concurrencyRaw) &&
    concurrencyRaw >= 1 &&
    concurrencyRaw <= 20
      ? concurrencyRaw
      : 1;

  const rateLimitMaxRaw = parseInt(
    process.env.SPEAKING_WORKER_RATE_LIMIT_MAX || '1',
    10,
  );
  const rateLimitMax =
    Number.isInteger(rateLimitMaxRaw) &&
    rateLimitMaxRaw >= 1 &&
    rateLimitMaxRaw <= 50
      ? rateLimitMaxRaw
      : 1;

  const rateLimitDurationMsRaw = parseInt(
    process.env.SPEAKING_WORKER_RATE_LIMIT_DURATION_MS || '1000',
    10,
  );
  const rateLimitDurationMs =
    Number.isInteger(rateLimitDurationMsRaw) && rateLimitDurationMsRaw >= 100
      ? rateLimitDurationMsRaw
      : 1000;

  const jobTimeoutMsRaw = parseInt(
    // Azure plus a content grade that sees the picture (measured 5-21 s alone).
    process.env.SPEAKING_JOB_TIMEOUT_MS || '45000',
    10,
  );
  const jobTimeoutMs =
    Number.isInteger(jobTimeoutMsRaw) && jobTimeoutMsRaw >= 5000
      ? jobTimeoutMsRaw
      : 45000;

  return { concurrency, rateLimitMax, rateLimitDurationMs, jobTimeoutMs };
}
