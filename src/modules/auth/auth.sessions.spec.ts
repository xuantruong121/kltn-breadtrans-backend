/* eslint-disable @typescript-eslint/require-await */
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import { AuthController } from './auth.controller';
import { getJwtSecret } from './auth.constants';
import { AuthService } from './auth.service';
import {
  ABSOLUTE_SESSION_LIFETIME_MS,
  AuthSessionStore,
  MAX_SESSIONS_PER_USER,
  ROTATION_GRACE_MS,
  SESSION_ONLY_IDLE_SECONDS,
  hashToken,
} from './session-store';

/** In-memory Redis with the string and set commands the session store uses. */
function memoryRedis() {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    store,
    sets,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    getdel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
    set: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => {
      keys.forEach((k) => store.delete(k));
      return keys.length;
    }),
    mget: jest.fn(async (keys: string[]) =>
      keys.map((k) => store.get(k) ?? null),
    ),
    sadd: jest.fn(async (k: string, ...m: string[]) => {
      const s = sets.get(k) ?? new Set<string>();
      m.forEach((x) => s.add(x));
      sets.set(k, s);
      return m.length;
    }),
    srem: jest.fn(async (k: string, ...m: string[]) => {
      m.forEach((x) => sets.get(k)?.delete(x));
      return m.length;
    }),
    smembers: jest.fn(async (k: string) => [...(sets.get(k) ?? [])]),
    expire: jest.fn(async () => 1),
    ttl: jest.fn(async () => -2),
    incr: jest.fn(async () => 1),
    // The rotation script only (session-store ROTATE_SCRIPT), run in one step.
    eval: jest.fn(
      async (
        _script: string,
        _n: number,
        sessionKey: string,
        deviceSet: string,
        presentedHash: string,
        nextJson: string,
        _ttl: string,
        deviceId: string,
      ) => {
        const cur = store.get(sessionKey);
        if (!cur) return [0];
        if ((JSON.parse(cur) as { hash: string }).hash !== presentedHash)
          return [2, cur];
        store.set(sessionKey, nextJson);
        const s = sets.get(deviceSet) ?? new Set<string>();
        s.add(deviceId);
        sets.set(deviceSet, s);
        return [1];
      },
    ),
  };
}

describe('AuthSessionStore', () => {
  it('stores only the hash of the refresh token', async () => {
    const redis = memoryRedis();
    const store = new AuthSessionStore(redis as any);
    await store.create(1, 'd1', 'secret-refresh', { remember: true });
    const raw = [...redis.store.values()].join('|');
    expect(raw).not.toContain('secret-refresh');
    expect((await store.get(1, 'd1'))?.hash).toBe(hashToken('secret-refresh'));
    expect(await redis.smembers('auth:sessions:1')).toEqual(['d1']);
  });

  it('keeps at most 10 devices, dropping the least recently used', async () => {
    const store = new AuthSessionStore(memoryRedis() as any);
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 2; i += 1)
      await store.create(1, `d${i}`, `t${i}`, { remember: true }, 1000 + i);
    const ids = (await store.list(1)).map((s) => s.deviceId).sort();
    expect(ids).toHaveLength(MAX_SESSIONS_PER_USER);
    expect(ids).not.toContain('d0');
    expect(ids).not.toContain('d1');
  });

  it('rotates the current token, renews the previous one only within the grace window, and revokes on reuse', async () => {
    const redis = memoryRedis();
    const store = new AuthSessionStore(redis as any);
    await store.create(1, 'd1', 'A', { remember: false }, 0);
    expect((await store.rotate(1, 'd1', 'A', 'B', 10)).kind).toBe('ROTATED');
    expect((await store.rotate(1, 'd1', 'A', 'C', 20)).kind).toBe('GRACE');
    // Still the token from the real rotation.
    expect((await store.get(1, 'd1'))?.hash).toBe(hashToken('B'));
    expect(
      (await store.rotate(1, 'd1', 'A', 'D', 20 + ROTATION_GRACE_MS)).kind,
    ).toBe('REUSED');
    expect(await store.get(1, 'd1')).toBeNull();
    expect(redis.store.has('user:1:device:d1:logged_out_at')).toBe(true);
    expect((await store.rotate(1, 'd1', 'B', 'E', 30)).kind).toBe('MISSING');
  });

  describe('session lifetimes (owner 2026-12-01)', () => {
    const HOUR = 60 * 60 * 1000;

    it('a session older than 180 days ends however recently it was used', async () => {
      const redis = memoryRedis();
      const store = new AuthSessionStore(redis as any);
      await store.create(1, 'd1', 'A', { remember: true }, 0);
      // Used every week, so it is never idle, yet the absolute cap still ends it.
      let token = 'A';
      for (let week = 1; week <= 25; week += 1) {
        const next = `T${week}`;
        const out = await store.rotate(
          1,
          'd1',
          token,
          next,
          week * 7 * 24 * HOUR,
        );
        expect(out.kind).toBe('ROTATED');
        token = next;
      }
      const atCap = ABSOLUTE_SESSION_LIFETIME_MS + 1;
      expect((await store.rotate(1, 'd1', token, 'X', atCap)).kind).toBe(
        'EXPIRED',
      );
      expect(await store.get(1, 'd1')).toBeNull();
      expect(redis.store.has('user:1:device:d1:logged_out_at')).toBe(true);
    });

    it('a remembered session just under 180 days old still rotates', async () => {
      const store = new AuthSessionStore(memoryRedis() as any);
      await store.create(1, 'd1', 'A', { remember: true }, 0);
      const out = await store.rotate(
        1,
        'd1',
        'A',
        'B',
        ABSOLUTE_SESSION_LIFETIME_MS - 1,
      );
      expect(out.kind).toBe('ROTATED');
    });

    it('a session that was not remembered ends after 12 hours without use', async () => {
      const redis = memoryRedis();
      const store = new AuthSessionStore(redis as any);
      await store.create(1, 'd1', 'A', { remember: false }, 0);
      expect((await store.rotate(1, 'd1', 'A', 'B', 11 * HOUR)).kind).toBe(
        'ROTATED',
      );
      // lastUsedAt moved to 11 h: 12 h after that is still fine, 12 h and a moment is not.
      expect((await store.rotate(1, 'd1', 'B', 'C', 23 * HOUR)).kind).toBe(
        'ROTATED',
      );
      expect((await store.rotate(1, 'd1', 'C', 'D', 35 * HOUR + 1)).kind).toBe(
        'EXPIRED',
      );
      expect(await store.get(1, 'd1')).toBeNull();
    });

    it('a remembered session is not cut by the 12-hour idle rule', async () => {
      const store = new AuthSessionStore(memoryRedis() as any);
      await store.create(1, 'd1', 'A', { remember: true }, 0);
      expect((await store.rotate(1, 'd1', 'A', 'B', 20 * 24 * HOUR)).kind).toBe(
        'ROTATED',
      );
    });

    it('the session key gets a 12-hour TTL when not remembered and 30 days when remembered', async () => {
      const redis = memoryRedis();
      const store = new AuthSessionStore(redis as any);
      const ttlOf = (key: string) =>
        (redis.set.mock.calls as unknown[][])
          .filter((c) => c[0] === key && c[2] === 'EX')
          .at(-1)?.[3];
      await store.create(1, 'short', 'A', { remember: false });
      await store.create(1, 'long', 'B', { remember: true });
      expect(ttlOf('auth:session:1:short')).toBe(SESSION_ONLY_IDLE_SECONDS);
      expect(ttlOf('auth:session:1:long')).toBe(30 * 24 * 3600);
    });

    it('a rotation keeps the session TTL of its kind and the device list at 30 days', async () => {
      const redis = memoryRedis();
      const store = new AuthSessionStore(redis as any);
      await store.create(1, 'short', 'A', { remember: false }, 0);
      await store.rotate(1, 'short', 'A', 'B', 1000);
      const call = redis.eval.mock.calls.at(-1) as unknown[];
      // ARGV: hash, new JSON, session TTL, device id, device-list TTL.
      expect(call[6]).toBe(String(SESSION_ONLY_IDLE_SECONDS));
      expect(call[8]).toBe(String(30 * 24 * 3600));
      expect(await store.rotate(1, 'short', 'B', 'C', 2000)).toMatchObject({
        kind: 'ROTATED',
      });
    });

    it('signing in without "remember" does not shorten the device list of the account', async () => {
      const redis = memoryRedis();
      const store = new AuthSessionStore(redis as any);
      await store.create(1, 'long', 'A', { remember: true });
      await store.create(1, 'short', 'B', { remember: false });
      const lastExpire = (redis.expire.mock.calls as unknown[][])
        .filter((c) => c[0] === 'auth:sessions:1')
        .at(-1);
      expect(lastExpire?.[1]).toBe(30 * 24 * 3600);
    });
  });

  it('revokes every device but the one kept', async () => {
    const store = new AuthSessionStore(memoryRedis() as any);
    await store.create(1, 'a', 'x', { remember: true });
    await store.create(1, 'b', 'y', { remember: true });
    await store.create(1, 'c', 'z', { remember: true });
    expect(await store.revokeAll(1, 'b')).toBe(2);
    expect((await store.list(1)).map((s) => s.deviceId)).toEqual(['b']);
  });
});

describe('refresh tokens, cookies and revocation', () => {
  const user = {
    id: 5,
    email: 'learner@example.com',
    role: 'STUDENT',
    password: '',
    profile: null,
  };
  let redis: ReturnType<typeof memoryRedis>;
  let service: AuthService;
  let controller: AuthController;
  const jwt = new JwtService({ secret: getJwtSecret() });

  const res = () => ({
    cookie: jest.fn(),
    clearCookie: jest.fn(),
  });
  const req = (cookie?: string, headers: Record<string, string> = {}) =>
    ({
      headers: {
        'x-requested-with': 'breadtrans',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120',
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
    }) as any;
  /** The last value set for a cookie (sign-ins also set the device cookie). */
  const cookieCall = (r: ReturnType<typeof res>, name = 'bt_rt') =>
    r.cookie.mock.calls.filter((c) => c[0] === name).at(-1);
  const cookieValue = (r: ReturnType<typeof res>, name = 'bt_rt') =>
    cookieCall(r, name)?.[1] as string;

  beforeEach(async () => {
    user.password = await bcrypt.hash('mot cum tu de nho', 4);
    redis = memoryRedis();
    const prisma: any = {
      user: {
        findUnique: jest.fn(async () => user),
        update: jest.fn(async () => user),
      },
      userConsent: { findMany: jest.fn(async () => []) },
      pushSubscription: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    };
    service = new AuthService(prisma, jwt, redis as any, {} as any);
    controller = new AuthController(service);
  });

  const login = async (rememberMe = false) => {
    const r = res();
    const body = await controller.login(
      { email: user.email, password: 'mot cum tu de nho', rememberMe },
      req(),
      r as any,
    );
    return { body, r, token: cookieValue(r) };
  };

  it('login puts the refresh token in an HttpOnly Strict cookie, never in the JSON', async () => {
    const { body, r, token } = await login(true);
    expect(body).not.toHaveProperty('refresh_token');
    expect(body).toHaveProperty('access_token');
    expect(r.cookie).toHaveBeenCalledWith(
      'bt_rt',
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'strict',
        path: '/auth',
        maxAge: 30 * 24 * 3600 * 1000,
      }),
    );
    // Not remembered: a session cookie without maxAge.
    const short = await login(false);
    expect(cookieCall(short.r)?.[2]).not.toHaveProperty('maxAge');
    // Signed with the refresh secret: the access secret cannot verify it.
    expect(() => jwt.verify(token)).toThrow();
  });

  it('a password reset landing during a sign-in refuses that sign-in (audit A2)', async () => {
    const prisma = (service as any).prisma;
    // The reset saves the new hash after this sign-in read the old one, and
    // revokes every session before this sign-in has made its own.
    prisma.user.update.mockImplementationOnce(async () => {
      await service.sessions.markPasswordChanged(user.id);
      await service.sessions.revokeAll(user.id);
      return user;
    });
    await expect(login()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await service.sessions.list(user.id)).toEqual([]);
  });

  it('a sign-in that starts after a password change goes through', async () => {
    await service.sessions.markPasswordChanged(user.id, Date.now() - 1000);
    const { body } = await login();
    expect(body).toHaveProperty('access_token');
    expect(await service.sessions.list(user.id)).toHaveLength(1);
  });

  it('refresh needs the CSRF header and an allowed origin', async () => {
    const { token } = await login();
    await expect(
      controller.refreshTokens(
        req(`bt_rt=${token}`, { 'x-requested-with': '' }),
        res() as any,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.refreshTokens(
        req(`bt_rt=${token}`, { origin: 'https://evil.example' }),
        res() as any,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refresh rotates the cookie, a parallel request with the old one gets no new cookie, a late reuse ends the session', async () => {
    const { token } = await login();
    const r1 = res();
    const first = await controller.refreshTokens(
      req(`bt_rt=${token}`),
      r1 as any,
    );
    expect(first).toHaveProperty('access_token');
    const next = cookieValue(r1);
    expect(next).toBeTruthy();
    expect(next).not.toBe(token);

    const r2 = res();
    await controller.refreshTokens(req(`bt_rt=${token}`), r2 as any);
    expect(r2.cookie).not.toHaveBeenCalled();

    // Past the grace window the old token is a reuse.
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    const r3 = res();
    await expect(
      controller.refreshTokens(req(`bt_rt=${token}`), r3 as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(r3.clearCookie).toHaveBeenCalled();
    await expect(
      controller.refreshTokens(req(`bt_rt=${next}`), res() as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    jest.restoreAllMocks();
  });

  it('refresh without a cookie is refused and clears the cookie', async () => {
    const r = res();
    await expect(
      controller.refreshTokens(req(), r as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(r.clearCookie).toHaveBeenCalledWith(
      'bt_rt',
      expect.objectContaining({ path: '/auth' }),
    );
  });

  it('changing the password signs out every other device', async () => {
    await login();
    await login();
    const sessions = await service.sessions.list(user.id);
    expect(sessions).toHaveLength(2);
    const keep = sessions[0].deviceId;
    const out = await service.changePassword(
      user.id,
      'mot cum tu de nho',
      'mot cum tu moi hon nua',
      keep,
    );
    expect(out.signedOutDevices).toBe(1);
    expect(
      (await service.sessions.list(user.id)).map((s) => s.deviceId),
    ).toEqual([keep]);
  });

  it('lists the devices with the current one marked and revokes the others', async () => {
    await login();
    await login();
    const [a] = await service.sessions.list(user.id);
    const list = await service.listSessions(user.id, a.deviceId);
    expect(list).toHaveLength(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(list[0].userAgent).toContain('Chrome');
    expect(await service.revokeOtherSessions(user.id, a.deviceId)).toEqual({
      revoked: 1,
    });
  });

  describe('a signed-out device gets no more push (owner 2026-12-11)', () => {
    const dropped = () =>
      (service as any).prisma.pushSubscription.deleteMany.mock.calls.map(
        (c: [{ where: unknown }]) => c[0].where,
      );
    const twoDevices = async () => {
      await login();
      await login();
      const [a, b] = await service.sessions.list(user.id);
      return [a.deviceId, b.deviceId];
    };
    const allBut = (deviceId: string) => ({
      userId: user.id,
      OR: [{ deviceId: null }, { deviceId: { not: deviceId } }],
    });

    it('logout drops the push of that device', async () => {
      const [a] = await twoDevices();
      await service.logout(user.id, a, 'access-token');
      expect(dropped()).toEqual([{ userId: user.id, deviceId: a }]);
    });

    it('signing a device out from another one drops its push', async () => {
      const [, b] = await twoDevices();
      await service.revokeSession(user.id, b);
      expect(dropped()).toEqual([{ userId: user.id, deviceId: b }]);
    });

    it('signing the other devices out keeps only this one', async () => {
      const [a] = await twoDevices();
      await service.revokeOtherSessions(user.id, a);
      expect(dropped()).toEqual([allBut(a)]);
    });

    it('a password change keeps only the device that made it', async () => {
      const [a] = await twoDevices();
      await service.changePassword(
        user.id,
        'mot cum tu de nho',
        'mot cum tu moi hon nua',
        a,
      );
      expect(dropped()).toEqual([allBut(a)]);
    });

    it('a session that merely ran out keeps its push', async () => {
      const { token } = await login(false);
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 13 * 3600 * 1000);
      await expect(
        controller.refreshTokens(req(`bt_rt=${token}`), res() as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      jest.restoreAllMocks();
      expect(dropped()).toEqual([]);
    });
  });

  describe('one browser stays one device', () => {
    const signIn = async (cookie?: string) => {
      const r = res();
      await controller.login(
        { email: user.email, password: 'mot cum tu de nho', rememberMe: true },
        req(cookie),
        r as any,
      );
      return r;
    };

    it('a sign-in sets the device cookie, and the next sign-in with it replaces the session', async () => {
      const first = await signIn();
      const device = cookieValue(first, 'bt_dev');
      expect(device).toMatch(/^[0-9a-f-]{36}$/);
      expect(cookieCall(first, 'bt_dev')?.[2]).toEqual(
        expect.objectContaining({ httpOnly: true, sameSite: 'strict' }),
      );
      await signIn(`bt_dev=${device}`);
      const sessions = await service.sessions.list(user.id);
      expect(sessions.map((s) => s.deviceId)).toEqual([device]);
    });

    it('without the cookie (another browser) a sign-in is a new device', async () => {
      await signIn();
      await signIn();
      expect(await service.sessions.list(user.id)).toHaveLength(2);
    });

    it('a malformed device cookie is ignored', async () => {
      const r = await signIn('bt_dev=evil');
      const [session] = await service.sessions.list(user.id);
      expect(session.deviceId).not.toBe('evil');
      expect(cookieValue(r, 'bt_dev')).toBe(session.deviceId);
    });

    it('logout keeps the device cookie, so the browser signs in again as the same device', async () => {
      const first = await signIn();
      const device = cookieValue(first, 'bt_dev');
      const out = res();
      await controller.logout(
        {
          user: { id: user.id, deviceId: device },
          headers: {
            authorization: 'Bearer x',
            'x-requested-with': 'breadtrans',
          },
        } as any,
        out as any,
      );
      expect(out.clearCookie.mock.calls.map((c) => c[0])).not.toContain(
        'bt_dev',
      );
      await signIn(`bt_dev=${device}`);
      expect(
        (await service.sessions.list(user.id)).map((s) => s.deviceId),
      ).toEqual([device]);
    });

    it('the Google code exchange uses the device cookie, not the id made at the callback', async () => {
      const device = '0b7c6a7e-4f2d-4f7b-9d65-2a1f3c9e8b10';
      redis.store.set(
        'auth:google:code:abc',
        JSON.stringify({ userId: user.id, deviceId: 'made-at-callback' }),
      );
      const r = res();
      await controller.exchangeGoogleCode(
        { code: 'abc' },
        req(`bt_dev=${device}`),
        r as any,
      );
      expect(
        (await service.sessions.list(user.id)).map((s) => s.deviceId),
      ).toEqual([device]);
      expect(cookieValue(r, 'bt_dev')).toBe(device);
    });
  });

  describe('Google sign-in follows the "Ghi nhớ đăng nhập" box (owner 2026-12-01)', () => {
    const exchange = async (body: { rememberMe?: boolean }) => {
      redis.store.set(
        'auth:google:code:abc',
        JSON.stringify({ userId: user.id, deviceId: 'made-at-callback' }),
      );
      const r = res();
      await controller.exchangeGoogleCode(
        { code: 'abc', ...body },
        req(),
        r as any,
      );
      return r;
    };

    it('rememberMe true: persistent cookie of 30 days and a remembered session', async () => {
      const r = await exchange({ rememberMe: true });
      expect(cookieCall(r)?.[2]).toMatchObject({
        maxAge: 30 * 24 * 3600 * 1000,
      });
      expect((await service.sessions.list(user.id))[0].remember).toBe(true);
    });

    it('rememberMe false: a session cookie and a session that is not remembered', async () => {
      const r = await exchange({ rememberMe: false });
      expect(cookieCall(r)?.[2]).not.toHaveProperty('maxAge');
      expect((await service.sessions.list(user.id))[0].remember).toBe(false);
    });

    it('rememberMe missing counts as false, like the password form', async () => {
      const r = await exchange({});
      expect(cookieCall(r)?.[2]).not.toHaveProperty('maxAge');
      expect((await service.sessions.list(user.id))[0].remember).toBe(false);
    });

    it('a refresh of a session that is not remembered keeps the session cookie', async () => {
      const first = await exchange({ rememberMe: false });
      const token = cookieValue(first);
      const out = res();
      await controller.refreshTokens(req(`bt_rt=${token}`), out as any);
      expect(cookieCall(out)?.[2]).not.toHaveProperty('maxAge');
    });
  });
});
