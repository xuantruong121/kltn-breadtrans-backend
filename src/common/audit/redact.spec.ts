import { redactForAudit } from './redact';

describe('redactForAudit', () => {
  it('hides the value of every key that can carry a secret', () => {
    const out = redactForAudit({
      email: 'a@b.com',
      password: 'Secret-1!',
      newPassword: 'x',
      refreshToken: 't',
      apiKey: 'k',
      Authorization: 'Bearer z',
      clientSecret: 's',
      otpCode: '123456',
      signature: 'sig',
      credentials: { user: 'u' },
      role: 'ADMIN',
    }) as Record<string, unknown>;

    expect(out).toEqual({
      email: 'a@b.com',
      password: '[redacted]',
      newPassword: '[redacted]',
      refreshToken: '[redacted]',
      apiKey: '[redacted]',
      Authorization: '[redacted]',
      clientSecret: '[redacted]',
      otpCode: '[redacted]',
      signature: '[redacted]',
      credentials: '[redacted]',
      role: 'ADMIN',
    });
  });

  it('does not hide content fields whose names only contain pass or key', () => {
    const out = redactForAudit({
      passage: 'Read this.',
      keywords: ['a', 'b'],
      keyPoint: 'x',
      bypass: true,
    });
    expect(out).toEqual({
      passage: 'Read this.',
      keywords: ['a', 'b'],
      keyPoint: 'x',
      bypass: true,
    });
  });

  it('hides secrets in nested objects and arrays', () => {
    const out = redactForAudit({
      users: [
        { name: 'A', password: 'p1' },
        { name: 'B', token: 't2' },
      ],
    });
    expect(out).toEqual({
      users: [
        { name: 'A', password: '[redacted]' },
        { name: 'B', token: '[redacted]' },
      ],
    });
  });

  it('shortens long strings and says how long they were', () => {
    const out = redactForAudit({ passage: 'x'.repeat(500), note: 'short' }) as {
      passage: string;
      note: string;
    };
    expect(out.note).toBe('short');
    expect(out.passage.startsWith('x'.repeat(200))).toBe(true);
    expect(out.passage).toContain('500');
    expect(out.passage.length).toBeLessThan(260);
  });

  it('keeps ten items of a long list and says how many there were', () => {
    const out = redactForAudit({
      ids: Array.from({ length: 25 }, (_, i) => i),
    });
    expect(out).toEqual({
      ids: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, '[…15 more]'],
    });
  });

  it('stops at three levels', () => {
    const out = redactForAudit({ a: { b: { c: { d: 1 } } } });
    expect(out).toEqual({ a: { b: { c: '[…]' } } });
  });

  it('keeps only the key names when the result is still over the size cap', () => {
    const wide: Record<string, string> = {};
    for (let i = 0; i < 60; i += 1) wide[`field${i}`] = 'y'.repeat(190);
    const out = redactForAudit(wide) as {
      truncated?: boolean;
      keys?: string[];
    };
    expect(out.truncated).toBe(true);
    expect(out.keys).toHaveLength(60);
    expect(JSON.stringify(out).length).toBeLessThan(4096);
  });

  it('passes plain values and empty input through', () => {
    expect(redactForAudit(undefined)).toBeNull();
    expect(redactForAudit(null)).toBeNull();
    expect(redactForAudit({})).toEqual({});
    expect(redactForAudit(42)).toBe(42);
    expect(redactForAudit(true)).toBe(true);
  });

  it('does not throw on a cycle', () => {
    const a: Record<string, unknown> = { name: 'loop' };
    a.self = a;
    expect(() => redactForAudit(a)).not.toThrow();
  });

  it('does not change what it was given', () => {
    const input = { password: 'p', list: [1, 2, 3] };
    redactForAudit(input);
    expect(input).toEqual({ password: 'p', list: [1, 2, 3] });
  });
});
