import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * How long a browser may reuse a preflight answer. The web app calls the API
 * on another origin (breadtrans.com to api.breadtrans.com) with an
 * Authorization header, so every call is preceded by OPTIONS. Chrome keeps
 * the answer 5 seconds unless the server says more; 7200 is its upper limit.
 */
export const CORS_MAX_AGE_SECONDS = 7200;

/**
 * Development opens every origin. Production allows only the origins in
 * CORS_ORIGIN (comma separated) and requests with no Origin header (server
 * calls, webhooks, Postman). The refresh cookie is SameSite=Strict, so it
 * reaches the API only from the same site; the origin list is the second lock.
 */
export function buildCorsOptions(
  env: { NODE_ENV?: string; CORS_ORIGIN?: string } = process.env,
): CorsOptions {
  if (env.NODE_ENV !== 'production')
    return { origin: true, credentials: true, maxAge: CORS_MAX_AGE_SECONDS };

  const allowedOrigins = (env.CORS_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`Origin "${origin}" not allowed by CORS policy`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // No allowedHeaders: the cors package then echoes the headers the browser
    // asks for in the preflight. A fixed list broke every call that sends
    // Idempotency-Key or x-trace-id. The origin list above is the real lock.
    maxAge: CORS_MAX_AGE_SECONDS,
  };
}
