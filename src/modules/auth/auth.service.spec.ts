import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { createMockContext, MockContext } from '../../prisma/prisma.mock';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { getRedisConnectionToken } from '@nestjs-modules/ioredis';
import { getOtpSecret } from './auth.constants';
import { EmailService } from '../../common/email/email.service';

jest.mock('bcrypt', () => ({
  genSalt: jest.fn().mockResolvedValue('salt'),
  hash: jest.fn().mockResolvedValue('hashedPassword'),
  compare: jest.fn().mockResolvedValue(true),
}));

describe('AuthService', () => {
  let service: AuthService;
  let mockCtx: MockContext;
  let module: TestingModule;
  let redisMock: Record<string, jest.Mock>;

  beforeEach(async () => {
    mockCtx = createMockContext();
    redisMock = {
      get: jest.fn(),
      getdel: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
      keys: jest.fn().mockResolvedValue([]),
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn(),
      sadd: jest.fn(),
      srem: jest.fn(),
      smembers: jest.fn().mockResolvedValue([]),
      mget: jest.fn().mockResolvedValue([]),
      ttl: jest.fn().mockResolvedValue(-2),
    };
    module = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: PrismaService,
          useValue: mockCtx.prisma,
        },
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn().mockReturnValue('mock-jwt-token'),
          },
        },
        {
          provide: getRedisConnectionToken('default'),
          useValue: redisMock,
        },
        {
          provide: EmailService,
          useValue: {
            sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('register', () => {
    it('should throw ConflictException if user already exists', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
      } as any);

      await expect(
        service.register({
          email: 'test@example.com',
          password: '123',
          fullName: 'Test',
          acceptTerms: true,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('two sign-ups with one e-mail at once: the second gets 409, not 500 (audit A14)', async () => {
      // Both passed the check; the second create hits the unique e-mail.
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);
      mockCtx.prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.2.1',
        }),
      );

      await expect(
        service.register({
          email: 'test@example.com',
          password: '123456',
          fullName: 'Test',
          acceptTerms: true,
        }),
      ).rejects.toThrow('Email này đã được đăng ký.');
    });

    it('should create a student immediately without email verification', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);
      mockCtx.prisma.user.create.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
        role: Role.STUDENT,
        profile: { fullName: 'Test User' },
      } as any);

      const result = await service.register(
        {
          email: 'test@example.com',
          password: '123456',
          fullName: 'Test User',
          acceptTerms: true,
        },
        { ip: '203.0.113.7', userAgent: 'Jest' },
      );

      expect(result).not.toHaveProperty('password');
      expect(mockCtx.prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role: Role.STUDENT,
            emailVerifiedAt: expect.any(Date),
            // Consent evidence is written with the account (owner 2026-11-16).
            consents: {
              create: [
                expect.objectContaining({
                  document: 'TERMS',
                  version: '2026-11-16',
                  method: 'EMAIL_SIGNUP',
                  ip: '203.0.113.7',
                  userAgent: 'Jest',
                }),
                expect.objectContaining({
                  document: 'PRIVACY',
                  version: '2026-11-16',
                  method: 'EMAIL_SIGNUP',
                }),
              ],
            },
          }),
        }),
      );
      expect(redisMock.set).not.toHaveBeenCalled();
    });
  });
  describe('login', () => {
    it('should throw UnauthorizedException for invalid email', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login(
          { email: 'invalid@example.com', password: '123' },
          'test-device',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('an unknown email still pays for one bcrypt compare, so timing hides which emails exist', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);
      (bcrypt.compare as jest.Mock).mockClear();
      // The mock answers true by default: a missing account must not sign in anyway.
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      await expect(
        service.login(
          { email: 'nobody@example.com', password: 'Secret#123' },
          'test-device',
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
      expect(bcrypt.compare).toHaveBeenCalledWith(
        'Secret#123',
        expect.any(String),
      );
    });

    it('an account without a password (Google only) pays the compare too and cannot sign in', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 7,
        email: 'google@example.com',
        password: null,
      } as any);
      (bcrypt.compare as jest.Mock).mockClear();
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      await expect(
        service.login(
          { email: 'google@example.com', password: 'Secret#123' },
          'test-device',
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    });

    it('should throw UnauthorizedException for invalid password', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
        password: 'hashedPassword',
      } as any);

      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

      await expect(
        service.login(
          { email: 'test@example.com', password: 'wrong' },
          'test-device',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should return token for valid credentials', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
        password: 'hashedPassword',
        role: Role.STUDENT,
      } as any);

      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      const result = await service.login(
        {
          email: 'test@example.com',
          password: 'password',
        },
        'test-device',
      );

      expect(result).toHaveProperty('access_token', 'mock-jwt-token');
      expect(result.user).toHaveProperty('email', 'test@example.com');
    });

    // Owner 2026-11-16: an account waiting for deletion gets no session, but
    // the right password hands out a one-time token to cancel the deletion.
    it('answers 403 ACCOUNT_PENDING_DELETION with a cancel token, no session', async () => {
      const scheduled = new Date('2026-11-23T10:00:00.000Z');
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
        password: 'hashedPassword',
        role: Role.STUDENT,
        deletionRequestedAt: new Date('2026-11-16T10:00:00.000Z'),
        deletionScheduledAt: scheduled,
        anonymizedAt: null,
      } as any);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      const error = await service
        .login({ email: 'test@example.com', password: 'password' }, 'dev')
        .catch((e) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      const body = error.getResponse();
      expect(body).toMatchObject({
        code: 'ACCOUNT_PENDING_DELETION',
        scheduledAt: scheduled.toISOString(),
      });
      expect(body.cancelToken).toMatch(/^[0-9a-f]{48}$/);
      expect(redisMock.set).toHaveBeenCalledWith(
        `account:deletion:cancel:${body.cancelToken}`,
        '1',
        'EX',
        600,
      );
      expect(mockCtx.prisma.user.update).not.toHaveBeenCalled();
    });

    it('a wrong password on a pending account reveals nothing', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
        password: 'hashedPassword',
        role: Role.STUDENT,
        deletionRequestedAt: new Date(),
        deletionScheduledAt: new Date(),
      } as any);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

      await expect(
        service.login({ email: 'test@example.com', password: 'x' }, 'dev'),
      ).rejects.toThrow(UnauthorizedException);
      expect(redisMock.set).not.toHaveBeenCalledWith(
        expect.stringMatching(/^account:deletion:cancel:/),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('an anonymous shell cannot sign in', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 2,
        email: 'deleted-1-1@deleted.invalid',
        password: 'hashedPassword',
        role: Role.STUDENT,
        anonymizedAt: new Date(),
      } as any);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      await expect(
        service.login(
          { email: 'deleted-1-1@deleted.invalid', password: 'x' },
          'dev',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('generateOtp & verifyOtp', () => {
    it('should generate a 6-digit OTP and store HMAC hash in Redis', async () => {
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'test@example.com',
      } as any);

      const redis = module.get(getRedisConnectionToken('default'));
      const result = await service.generateOtp('test@example.com');

      expect(result).toHaveProperty('message');
      expect(redis.set).toHaveBeenCalledTimes(1);
      const [key, hash, mode, ttl] = (redis.set as jest.Mock).mock.calls[0];
      expect(key).toBe('otp:test@example.com');
      expect(hash).toHaveLength(64); // SHA-256 hex length
      expect(mode).toBe('EX');
      expect(ttl).toBe(300);
    });

    it('answers an unknown email like a known one and stores no code', async () => {
      const redis = module.get(getRedisConnectionToken('default'));
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);
      const out = await service.generateOtp('unknown@example.com');
      expect(out.message).toMatch(/Nếu email có tài khoản/);
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('should verify matching OTP and delete key from Redis', async () => {
      const redis = module.get(getRedisConnectionToken('default'));
      const testOtp = '123456';
      const expectedHash = crypto
        .createHmac('sha256', getOtpSecret())
        .update(testOtp)
        .digest('hex');

      (redis.get as jest.Mock).mockResolvedValueOnce(expectedHash);

      const result = await service.verifyOtp('test@example.com', testOtp);
      expect(result).toEqual({ message: 'Xác thực OTP thành công.' });
      expect(redis.del).toHaveBeenCalledWith(
        'otp:test@example.com',
        'otp:attempts:test@example.com',
      );
    });

    it('should reject invalid OTP', async () => {
      const redis = module.get(getRedisConnectionToken('default'));
      (redis.get as jest.Mock).mockResolvedValueOnce('stored-hash');

      await expect(
        service.verifyOtp('test@example.com', 'wrong-otp'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('loginWithGoogle & linkGoogleWithPassword', () => {
    const originalEnv = process.env.GOOGLE_CLIENT_ID;

    beforeEach(() => {
      process.env.GOOGLE_CLIENT_ID =
        'test-client-id.apps.googleusercontent.com';
    });

    afterEach(() => {
      process.env.GOOGLE_CLIENT_ID = originalEnv;
    });

    it('should create a new STUDENT user and AuthAccount on first Google login', async () => {
      jest
        .spyOn((service as any).googleClient, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-123',
            email: 'newuser@gmail.com',
            email_verified: true,
            name: 'Google Learner',
            picture: 'https://lh3.googleusercontent.com/pic.jpg',
          }),
        });

      mockCtx.prisma.authAccount.findUnique.mockResolvedValue(null);
      mockCtx.prisma.user.findUnique.mockResolvedValue(null);
      mockCtx.prisma.user.create.mockResolvedValue({
        id: 99,
        email: 'newuser@gmail.com',
        role: Role.STUDENT,
        profile: {
          fullName: 'Google Learner',
          avatar: 'https://lh3.googleusercontent.com/pic.jpg',
        },
      } as any);

      // No consent yet: nothing is created (owner 2026-11-16).
      await expect(
        service.loginWithGoogle({
          credential: 'valid-id-token',
          deviceId: 'device-abc',
        }),
      ).rejects.toMatchObject({
        response: { code: 'CONSENT_REQUIRED' },
      });
      expect(mockCtx.prisma.user.create).not.toHaveBeenCalled();

      const res = await service.loginWithGoogle(
        {
          credential: 'valid-id-token',
          deviceId: 'device-abc',
          acceptTerms: true,
        },
        { ip: '198.51.100.2', userAgent: 'Jest' },
      );

      expect(res).toHaveProperty('access_token');
      expect(mockCtx.prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            consents: {
              create: [
                expect.objectContaining({
                  document: 'TERMS',
                  method: 'GOOGLE_SIGNUP',
                  ip: '198.51.100.2',
                }),
                expect.objectContaining({
                  document: 'PRIVACY',
                  method: 'GOOGLE_SIGNUP',
                }),
              ],
            },
          }),
        }),
      );
      expect(res).toHaveProperty('refresh_token');
      expect(res.user.role).toBe(Role.STUDENT);
      expect(mockCtx.prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'newuser@gmail.com',
            password: null,
            role: Role.STUDENT,
            authAccounts: {
              create: {
                provider: 'GOOGLE',
                providerAccountId: 'google-sub-123',
              },
            },
          }),
        }),
      );
    });

    it('should login immediately if AuthAccount already exists', async () => {
      jest
        .spyOn((service as any).googleClient, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'existing-google-sub',
            email: 'existing@gmail.com',
            email_verified: true,
            name: 'Existing User',
          }),
        });

      mockCtx.prisma.authAccount.findUnique.mockResolvedValue({
        id: 1,
        provider: 'GOOGLE',
        providerAccountId: 'existing-google-sub',
        user: {
          id: 50,
          email: 'existing@gmail.com',
          role: Role.STUDENT,
          profile: { fullName: 'Existing User' },
        },
      } as never);

      mockCtx.prisma.user.update.mockResolvedValue({} as any);

      const res = await service.loginWithGoogle({
        credential: 'valid-id-token',
        deviceId: 'device-xyz',
      });

      expect(res.user.id).toBe(50);
      expect(mockCtx.prisma.user.create).not.toHaveBeenCalled();
    });

    it('Google sign-in remembers the session only when rememberMe is true (owner 2026-12-01)', async () => {
      jest
        .spyOn((service as any).googleClient, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'existing-google-sub',
            email: 'existing@gmail.com',
            email_verified: true,
            name: 'Existing User',
          }),
        });
      mockCtx.prisma.authAccount.findUnique.mockResolvedValue({
        id: 1,
        provider: 'GOOGLE',
        providerAccountId: 'existing-google-sub',
        user: {
          id: 50,
          email: 'existing@gmail.com',
          role: Role.STUDENT,
          profile: { fullName: 'Existing User' },
        },
      } as never);
      mockCtx.prisma.user.update.mockResolvedValue({} as any);

      const signIn = (rememberMe?: boolean) =>
        service.loginWithGoogle({
          credential: 'valid-id-token',
          deviceId: 'device-xyz',
          ...(rememberMe === undefined ? {} : { rememberMe }),
        });

      expect((await signIn(true)).remember).toBe(true);
      expect((await signIn(false)).remember).toBe(false);
      expect((await signIn()).remember).toBe(false);
    });

    it('should throw ACCOUNT_LINK_REQUIRED if email already exists as a password account', async () => {
      jest
        .spyOn((service as any).googleClient, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'unlinked-sub',
            email: 'passworduser@gmail.com',
            email_verified: true,
            name: 'Password User',
          }),
        });

      mockCtx.prisma.authAccount.findUnique.mockResolvedValue(null);
      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 12,
        email: 'passworduser@gmail.com',
        password: 'hashedpassword',
      } as any);

      await expect(
        service.loginWithGoogle({ credential: 'token-with-existing-email' }),
      ).rejects.toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'ACCOUNT_LINK_REQUIRED',
          }),
        }),
      );
    });

    it('should successfully link account when providing correct password', async () => {
      jest
        .spyOn((service as any).googleClient, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-to-link',
            email: 'linkme@gmail.com',
            email_verified: true,
            name: 'Link Me',
          }),
        });

      mockCtx.prisma.user.findUnique.mockResolvedValue({
        id: 15,
        email: 'linkme@gmail.com',
        password: 'valid-hashed-password',
        role: Role.STUDENT,
        profile: { fullName: 'Link Me' },
      } as any);
      mockCtx.prisma.authAccount.upsert.mockResolvedValue({} as never);
      mockCtx.prisma.user.update.mockResolvedValue({} as any);

      const res = await service.linkGoogleWithPassword({
        email: 'linkme@gmail.com',
        password: 'valid-password',
        credential: 'google-id-token',
        deviceId: 'device-link',
      });

      expect(res.user.id).toBe(15);
      expect(mockCtx.prisma.authAccount.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            provider_providerAccountId: {
              provider: 'GOOGLE',
              providerAccountId: 'google-sub-to-link',
            },
          },
        }),
      );
    });
  });
});
