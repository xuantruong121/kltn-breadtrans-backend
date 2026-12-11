/* eslint-disable @typescript-eslint/require-await */
import * as bcrypt from 'bcrypt';

import { AuthService } from './auth.service';

/** Minimal in-memory Redis covering the commands the reset flow uses. */
function memoryRedis() {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    store,
    set: jest.fn(async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    getdel: jest.fn(async (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    }),
    del: jest.fn(async (...keys: string[]) => {
      keys.forEach((k) => store.delete(k));
      return keys.length;
    }),
    keys: jest.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '');
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    }),
    sets,
    sadd: jest.fn(async (key: string, ...members: string[]) => {
      const set = sets.get(key) ?? new Set<string>();
      members.forEach((m) => set.add(m));
      sets.set(key, set);
      return members.length;
    }),
    srem: jest.fn(async (key: string, ...members: string[]) => {
      members.forEach((m) => sets.get(key)?.delete(m));
      return members.length;
    }),
    smembers: jest.fn(async (key: string) => [...(sets.get(key) ?? [])]),
    mget: jest.fn(async (keys: string[]) =>
      keys.map((k) => store.get(k) ?? null),
    ),
    expire: jest.fn(async () => 1),
  };
}

describe('AuthService password reset', () => {
  const user = { id: 7, email: 'learner@example.com', password: 'old-hash' };
  let redis: ReturnType<typeof memoryRedis>;
  let prisma: any;
  let email: {
    sendPasswordResetEmail: jest.Mock;
    sendPasswordChanged: jest.Mock;
    canDeliver: jest.Mock;
  };
  let service: AuthService;
  const tokenFrom = () =>
    /token=([0-9a-f]+)/.exec(
      email.sendPasswordResetEmail.mock.calls.at(-1)?.[1] ?? '',
    )?.[1] ?? '';

  beforeEach(() => {
    redis = memoryRedis();
    prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.email === user.email || where.id === user.id ? user : null,
        ),
        update: jest.fn(async () => user),
      },
      pushSubscription: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    };
    email = {
      sendPasswordResetEmail: jest.fn(async () => undefined),
      sendPasswordChanged: jest.fn(async () => undefined),
      canDeliver: jest.fn(() => true),
    };
    service = new AuthService(prisma, {} as any, redis as any, email as any);
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const unknown = await service.requestPasswordReset('nobody@example.com');
    const known = await service.requestPasswordReset(user.email);
    expect(unknown).toEqual(known);
    expect(email.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  });

  it('resets the password with the emailed token, once, and revokes sessions', async () => {
    await service.sessions.create(user.id, 'phone', 'refresh', {
      remember: true,
    });
    await service.requestPasswordReset(user.email);
    const token = tokenFrom();
    expect(token).toHaveLength(64);
    expect([...redis.store.keys()].some((k) => k.includes(token))).toBe(false); // only the hash is stored

    await service.resetPassword(token, 'New-Password-1!');
    const saved = prisma.user.update.mock.calls[0][0].data.password;
    expect(await bcrypt.compare('New-Password-1!', saved)).toBe(true);
    expect(await service.sessions.get(user.id, 'phone')).toBeNull();
    // Access tokens already issued to that device are refused from now on.
    expect(redis.store.has(`user:${user.id}:device:phone:logged_out_at`)).toBe(
      true,
    );
    // And none of them gets another push (owner 2026-12-11).
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { userId: user.id },
    });

    await expect(service.resetPassword(token, 'Another-1!')).rejects.toThrow(
      'không hợp lệ',
    );
  });

  it('rate-limits repeated requests for 60 seconds without revealing it', async () => {
    const first = await service.requestPasswordReset(user.email);
    const second = await service.requestPasswordReset(user.email);
    expect(second).toEqual(first);
    expect(email.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  });

  it('a newer link invalidates the older one', async () => {
    await service.requestPasswordReset(user.email);
    const older = tokenFrom();
    redis.store.delete(`auth:password-reset:cooldown:${user.email}`);
    await service.requestPasswordReset(user.email);
    const newer = tokenFrom();
    await expect(
      service.resetPassword(older, 'X-Password-1!'),
    ).rejects.toThrow();
    await expect(
      service.resetPassword(newer, 'Y-Password-1!'),
    ).resolves.toBeDefined();
  });

  it('refuses an unknown token', async () => {
    await expect(
      service.resetPassword('f'.repeat(64), 'Z-Password-1!'),
    ).rejects.toThrow();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(email.sendPasswordChanged).not.toHaveBeenCalled();
  });

  describe('checking a link without using it (owner 2026-11-28)', () => {
    it('a fresh link is valid, an unknown one is not', async () => {
      await service.requestPasswordReset(user.email);
      expect(await service.isPasswordResetTokenValid(tokenFrom())).toBe(true);
      expect(await service.isPasswordResetTokenValid('f'.repeat(64))).toBe(
        false,
      );
    });

    it('looking at a link twice leaves it usable', async () => {
      await service.requestPasswordReset(user.email);
      const token = tokenFrom();
      expect(await service.isPasswordResetTokenValid(token)).toBe(true);
      expect(await service.isPasswordResetTokenValid(token)).toBe(true);
      await expect(
        service.resetPassword(token, 'New-Password-1!'),
      ).resolves.toBeDefined();
    });

    it('a used link is no longer valid', async () => {
      await service.requestPasswordReset(user.email);
      const token = tokenFrom();
      await service.resetPassword(token, 'New-Password-1!');
      expect(await service.isPasswordResetTokenValid(token)).toBe(false);
    });

    it('an older link is not valid once a newer one was issued', async () => {
      await service.requestPasswordReset(user.email);
      const older = tokenFrom();
      redis.store.delete(`auth:password-reset:cooldown:${user.email}`);
      await service.requestPasswordReset(user.email);
      const newer = tokenFrom();
      expect(await service.isPasswordResetTokenValid(older)).toBe(false);
      expect(await service.isPasswordResetTokenValid(newer)).toBe(true);
    });

    it('a link whose keys expired is not valid', async () => {
      await service.requestPasswordReset(user.email);
      const token = tokenFrom();
      // Redis drops both keys after 15 minutes; the in-memory store has no clock.
      [...redis.store.keys()]
        .filter((k) => k.startsWith('auth:password-reset:'))
        .forEach((k) => redis.store.delete(k));
      expect(await service.isPasswordResetTokenValid(token)).toBe(false);
    });

    it('never writes or deletes anything', async () => {
      await service.requestPasswordReset(user.email);
      const token = tokenFrom();
      redis.set.mockClear();
      redis.del.mockClear();
      redis.getdel.mockClear();
      await service.isPasswordResetTokenValid(token);
      await service.isPasswordResetTokenValid('f'.repeat(64));
      expect(redis.set).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
      expect(redis.getdel).not.toHaveBeenCalled();
    });
  });

  describe('password changed notice (owner 2026-11-21)', () => {
    it('tells the mailbox after a reset that every device was signed out', async () => {
      await service.requestPasswordReset(user.email);
      await service.resetPassword(tokenFrom(), 'New-Password-1!');
      expect(email.sendPasswordChanged).toHaveBeenCalledWith(
        user.email,
        expect.objectContaining({
          subject: 'Mật khẩu tài khoản BreadTrans vừa được đổi',
          html: expect.stringContaining('đăng xuất trên mọi thiết bị'),
        }),
      );
    });

    it('a failing notice does not fail the reset', async () => {
      email.sendPasswordChanged.mockRejectedValue(new Error('SMTP down'));
      await service.requestPasswordReset(user.email);
      await expect(
        service.resetPassword(tokenFrom(), 'New-Password-1!'),
      ).resolves.toEqual({ message: 'Đặt lại mật khẩu thành công.' });
    });

    it('keeps the device that changed it, from the account page', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...user,
        password: await bcrypt.hash('Old-Password-1!', 4),
      });
      await service.changePassword(
        user.id,
        'Old-Password-1!',
        'New-Password-1!',
        'laptop',
      );
      expect(email.sendPasswordChanged).toHaveBeenCalledWith(
        user.email,
        expect.objectContaining({
          html: expect.stringContaining('đăng xuất trên các thiết bị khác'),
        }),
      );
    });
  });
  describe('an admin sends the reset link (owner 2026-11-28)', () => {
    const resetKeys = () =>
      [...redis.store.keys()].filter((k) =>
        k.startsWith('auth:password-reset:'),
      );

    it('sends the link, stores only the hash, and the link resets once', async () => {
      await expect(service.sendPasswordResetForAdmin(user.id)).resolves.toEqual(
        {
          status: 'SENT',
          email: user.email,
        },
      );
      expect(email.sendPasswordResetEmail).toHaveBeenCalledWith(
        user.email,
        expect.stringContaining('/reset-password?token='),
      );
      const token = tokenFrom();
      expect(token).toHaveLength(64);
      expect([...redis.store.keys()].some((k) => k.includes(token))).toBe(
        false,
      );

      await service.resetPassword(token, 'New-Password-1!');
      await expect(
        service.resetPassword(token, 'Another-1!'),
      ).rejects.toThrow();
    });

    it('answers COOLDOWN for a second request within a minute, sending nothing', async () => {
      await service.sendPasswordResetForAdmin(user.id);
      await expect(service.sendPasswordResetForAdmin(user.id)).resolves.toEqual(
        {
          status: 'COOLDOWN',
          email: user.email,
        },
      );
      expect(email.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    });

    it('shares the minute with the learner own request', async () => {
      await service.requestPasswordReset(user.email);
      await expect(service.sendPasswordResetForAdmin(user.id)).resolves.toEqual(
        {
          status: 'COOLDOWN',
          email: user.email,
        },
      );
      expect(email.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    });

    it('does not issue a token for a test domain that cannot receive mail', async () => {
      email.canDeliver.mockReturnValue(false);
      await expect(service.sendPasswordResetForAdmin(user.id)).resolves.toEqual(
        {
          status: 'UNDELIVERABLE',
          email: user.email,
        },
      );
      expect(email.sendPasswordResetEmail).not.toHaveBeenCalled();
      expect(resetKeys()).toEqual([]);
    });

    it('answers EMAIL_FAILED when the mail cannot be sent', async () => {
      email.sendPasswordResetEmail.mockRejectedValue(new Error('SMTP down'));
      await expect(service.sendPasswordResetForAdmin(user.id)).resolves.toEqual(
        {
          status: 'EMAIL_FAILED',
          email: user.email,
        },
      );
    });

    it('a newer admin link makes the older one useless', async () => {
      await service.sendPasswordResetForAdmin(user.id);
      const older = tokenFrom();
      redis.store.delete(`auth:password-reset:cooldown:${user.email}`);
      await service.sendPasswordResetForAdmin(user.id);
      const newer = tokenFrom();
      await expect(
        service.resetPassword(older, 'X-Password-1!'),
      ).rejects.toThrow();
      await expect(
        service.resetPassword(newer, 'Y-Password-1!'),
      ).resolves.toBeDefined();
    });

    it('is a 404 for a user that does not exist', async () => {
      await expect(service.sendPasswordResetForAdmin(999)).rejects.toThrow(
        'không tồn tại',
      );
      expect(email.sendPasswordResetEmail).not.toHaveBeenCalled();
    });
  });
});
