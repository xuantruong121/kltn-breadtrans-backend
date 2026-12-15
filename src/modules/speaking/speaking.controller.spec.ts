import { Test, TestingModule } from '@nestjs/testing';
import { SpeakingController } from './speaking.controller';
import { SpeakingService } from './speaking.service';
import { WordIpaService } from './word-ipa.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AiRateLimitGuard } from '../../common/guards/ai-rate-limit.guard';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Role } from '@prisma/client';

describe('SpeakingController - Security & AI Quota', () => {
  let controller: SpeakingController;
  let service: jest.Mocked<Partial<SpeakingService>>;

  beforeEach(async () => {
    service = {
      evaluateSpeakingPart3To5: jest.fn().mockResolvedValue({
        score: 80,
        feedback: 'Good structure',
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SpeakingController],
      providers: [
        {
          provide: SpeakingService,
          useValue: service,
        },
        { provide: WordIpaService, useValue: { lookup: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AiRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<SpeakingController>(SpeakingController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('P3-PRE-03: submitPart3To5 must have AiRateLimitGuard applied', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      controller.submitPart3To5,
    );
    expect(guards).toBeDefined();
    expect(guards).toContain(AiRateLimitGuard);
  });

  it('a Speaking answer takes its AI grading in the service, where a replay is known (2026-11-18)', () => {
    for (const handler of [
      controller.createUploadIntent,
      controller.finalizeUpload,
      controller.submitAudio,
    ])
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).not.toContain(
        AiRateLimitGuard,
      );
  });

  it('the sample voice takes no AI grading, only a per-minute limit (owner 2026-12-15)', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, controller.generateTts) ?? [],
    ).not.toContain(AiRateLimitGuard);
    expect(
      Reflect.getMetadata('THROTTLER:LIMITdefault', controller.generateTts),
    ).toBe(30);
  });

  it('submitPart3To5 delegates to speakingService.evaluateSpeakingPart3To5', async () => {
    const result = await controller.submitPart3To5(
      'Sample prompt',
      'Student answer',
    );
    expect(service.evaluateSpeakingPart3To5).toHaveBeenCalledWith(
      'Sample prompt',
      'Student answer',
    );
    expect(result).toEqual({
      score: 80,
      feedback: 'Good structure',
    });
  });

  it('getMySubmissions delegates to speakingService.getMySubmissions with req.user.id', async () => {
    service.getMySubmissions = jest
      .fn()
      .mockResolvedValue([
        { id: 101, exerciseId: 5, status: 'COMPLETED', overallScore: 8.5 },
      ]);

    const req = { user: { id: 42, role: Role.STUDENT } };
    const result = await controller.getMySubmissions(req);

    expect(service.getMySubmissions).toHaveBeenCalledWith(42);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(101);
  });

  it('exposes both static history routes', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, controller.getMySubmissions),
    ).toBe('submissions/my');
    expect(
      Reflect.getMetadata(PATH_METADATA, controller.getMySubmissionsLegacy),
    ).toBe('my-submissions');
  });
});

describe('AiRateLimitGuard on Speaking Endpoints', () => {
  let guard: AiRateLimitGuard;
  let mockRedis: {
    incr: jest.Mock;
    expire: jest.Mock;
    decr: jest.Mock;
  };

  beforeEach(() => {
    mockRedis = {
      incr: jest.fn(),
      expire: jest.fn(),
      decr: jest.fn(),
    };
    guard = new AiRateLimitGuard(mockRedis as any);
  });

  const createMockContext = (user: any) => {
    const req = { user };
    const res = { setHeader: jest.fn() };
    return {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;
  };

  it('SEC03: Student Speaking within quota is allowed', async () => {
    mockRedis.incr.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);

    const context = createMockContext({ id: 10, role: Role.STUDENT });
    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(mockRedis.incr).toHaveBeenCalled();
  });

  it('SEC04: Student Speaking exhausted quota throws 429 TooManyRequests', async () => {
    mockRedis.incr.mockResolvedValue(31); // Exceeds limit of 30

    const context = createMockContext({ id: 10, role: Role.STUDENT });

    await expect(guard.canActivate(context)).rejects.toThrow(HttpException);
    try {
      await guard.canActivate(context);
    } catch (err: unknown) {
      expect((err as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // Each refused request puts the count back.
    expect(mockRedis.decr).toHaveBeenCalledTimes(2);
  });

  it('ADMIN bypasses quota counter', async () => {
    const adminCtx = createMockContext({ id: 1, role: Role.ADMIN });

    expect(await guard.canActivate(adminCtx)).toBe(true);
    expect(mockRedis.incr).not.toHaveBeenCalled();
  });
});
