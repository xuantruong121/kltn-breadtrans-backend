import { buildCorsOptions } from './cors';

type OriginCallback = (error: Error | null, allow?: boolean) => void;
type OriginFn = (origin: string | undefined, callback: OriginCallback) => void;

/** What the production CORS check answers for one Origin header. */
function verdict(
  options: ReturnType<typeof buildCorsOptions>,
  origin?: string,
) {
  const check = options.origin as OriginFn;
  let result: { error: Error | null; allow?: boolean } | undefined;
  check(origin, (error, allow) => {
    result = { error, allow };
  });
  return result;
}

describe('buildCorsOptions', () => {
  const production = {
    NODE_ENV: 'production',
    CORS_ORIGIN: 'https://breadtrans.com, https://breadtrans.vercel.app',
  };

  it('lets the web origin call the API directly, with its cookie', () => {
    const options = buildCorsOptions(production);
    expect(verdict(options, 'https://breadtrans.com')).toEqual({
      error: null,
      allow: true,
    });
    expect(options.credentials).toBe(true);
    expect(options.allowedHeaders).toEqual(
      expect.arrayContaining(['Authorization', 'X-Requested-With']),
    );
  });

  it('refuses an origin that is not on the list', () => {
    const answer = verdict(
      buildCorsOptions(production),
      'https://evil.example',
    );
    expect(answer?.error).toBeInstanceOf(Error);
    expect(answer?.allow).toBeUndefined();
  });

  it('lets a request without an Origin through (server calls, webhooks)', () => {
    expect(verdict(buildCorsOptions(production), undefined)).toEqual({
      error: null,
      allow: true,
    });
  });

  it('lets the browser reuse a preflight for two hours', () => {
    // A cross-origin call with an Authorization header is always preceded by
    // OPTIONS; Chrome keeps the answer 5 seconds unless the server says more.
    expect(buildCorsOptions(production).maxAge).toBe(7200);
    expect(buildCorsOptions({ NODE_ENV: 'development' }).maxAge).toBe(7200);
  });

  it('opens every origin outside production only', () => {
    const options = buildCorsOptions({ NODE_ENV: 'development' });
    expect(options.origin).toBe(true);
    expect(options.credentials).toBe(true);
  });

  it('allows nothing when production has no CORS_ORIGIN', () => {
    const answer = verdict(
      buildCorsOptions({ NODE_ENV: 'production' }),
      'https://breadtrans.com',
    );
    expect(answer?.error).toBeInstanceOf(Error);
  });
});
