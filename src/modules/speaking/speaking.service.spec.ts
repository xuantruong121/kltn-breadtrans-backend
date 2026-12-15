import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { buildDialogueSsml, SpeakingService } from './speaking.service';
import { createWavBuffer } from './speaking-audio-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { UploadService } from '../upload/upload.service';

type MockFn = jest.Mock;
type MockPrisma = {
  $queryRaw: MockFn;
  $executeRaw: MockFn;
  $transaction: MockFn;
  speakingExercise: { findUnique: MockFn; findMany: MockFn };
  speakingSubmission: {
    findUnique: MockFn;
    findMany: MockFn;
    count: MockFn;
    create: MockFn;
  };
  dictionaryEntry: { findFirst: MockFn };
};

describe('SpeakingService - Durable Submissions & Security', () => {
  let service: SpeakingService;
  let mockPrisma: MockPrisma;
  let mockAiService: {
    assessPronunciation: MockFn;
    evaluateSpeakingPart3To5: MockFn;
  };
  let mockUploadService: {
    putPrivateObjectAtKey: MockFn;
    deleteFile: MockFn;
    getRecordingDownloadUrl: MockFn;
  };
  let mockWorker: { triggerProcessing: MockFn };

  beforeEach(() => {
    mockPrisma = {
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn(),
      $transaction: jest.fn((callback: (tx: MockPrisma) => unknown) =>
        Promise.resolve(callback(mockPrisma)),
      ),
      speakingExercise: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      speakingSubmission: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
      },
      dictionaryEntry: {
        findFirst: jest.fn(),
      },
    };
    mockAiService = {
      assessPronunciation: jest.fn(),
      evaluateSpeakingPart3To5: jest.fn(),
    };
    mockUploadService = {
      putPrivateObjectAtKey: jest.fn().mockResolvedValue({
        key: 'speaking_audio/test-123.wav',
        url: 'https://r2.example.com/speaking_audio/test-123.wav',
      }),
      deleteFile: jest.fn().mockResolvedValue(undefined),
      getRecordingDownloadUrl: jest
        .fn()
        .mockResolvedValue('https://signed-r2.example.com/audio'),
    };
    mockWorker = {
      triggerProcessing: jest.fn(),
    };

    service = new SpeakingService(
      mockPrisma as unknown as PrismaService,
      mockAiService as unknown as AiService,
      mockUploadService as unknown as UploadService,
      mockWorker as unknown as import('./speaking-worker.service').SpeakingWorkerService,
    );
  });

  it('builds dialogue SSML with distinct voices and no spoken speaker labels', () => {
    const ssml = buildDialogueSsml(
      [
        { speaker: 'Customer', text: 'My package is late.' },
        { speaker: 'Agent', text: 'I can check that for you.' },
      ],
      'US',
    );

    expect(ssml).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>My package is late.",
    );
    expect(ssml).toContain(
      "<voice name='en-US-GuyNeural'><prosody rate='1.0'>I can check that for you.",
    );
    expect(ssml).toContain('My package is late.');
    expect(ssml).toContain('I can check that for you.');
    expect(ssml).not.toContain('Customer:');
    expect(ssml).not.toContain('Agent:');
    expect(ssml).not.toContain('<break');

    const namedSpeakers = buildDialogueSsml(
      [
        { speaker: 'Linh', text: 'Are we still presenting on Wednesday?' },
        { speaker: 'Mark', text: 'Not anymore. The client moved it.' },
      ],
      'US',
    );
    expect(namedSpeakers).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>Are we still presenting",
    );
    expect(namedSpeakers).toContain(
      "<voice name='en-US-GuyNeural'><prosody rate='1.0'>Not anymore.",
    );

    const explicitVoiceKeys = buildDialogueSsml(
      [
        { speaker: 'Alex', voiceKey: 'male-01', text: 'I will call you back.' },
        { speaker: 'Taylor', voiceKey: 'female-01', text: 'Thank you.' },
      ],
      'US',
    );
    expect(explicitVoiceKeys).toContain(
      "<voice name='en-US-GuyNeural'><prosody rate='1.0'>I will call you back.",
    );
    expect(explicitVoiceKeys).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>Thank you.",
    );
  });

  it('gives the CMS exchange labels A/B and Man/Woman two voices in either accent', () => {
    const exchange = [
      { speaker: 'A', text: 'Is this seat free?' },
      { speaker: 'B', text: 'Yes, go ahead.' },
      { speaker: 'A', text: 'Thanks.' },
    ];
    const us = buildDialogueSsml(exchange, 'US');
    expect(us).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>Is this seat free?",
    );
    expect(us).toContain(
      "<voice name='en-US-GuyNeural'><prosody rate='1.0'>Yes, go ahead.",
    );
    expect(us).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>Thanks.",
    );
    const uk = buildDialogueSsml(exchange, 'UK');
    expect(uk).toContain(
      "<voice name='en-GB-SoniaNeural'><prosody rate='1.0'>Is this seat free?",
    );
    expect(uk).toContain(
      "<voice name='en-GB-RyanNeural'><prosody rate='1.0'>Yes, go ahead.",
    );
    // "Man" speaks first and still takes the male voice through its voiceKey.
    const gendered = buildDialogueSsml(
      [
        { speaker: 'Man', voiceKey: 'male-01', text: 'Where is the lift?' },
        { speaker: 'Woman', voiceKey: 'female-01', text: 'On your left.' },
      ],
      'US',
    );
    expect(gendered).toContain(
      "<voice name='en-US-GuyNeural'><prosody rate='1.0'>Where is the lift?",
    );
    expect(gendered).toContain(
      "<voice name='en-US-JennyNeural'><prosody rate='1.0'>On your left.",
    );
  });

  describe('submitAudio', () => {
    const validWav = createWavBuffer({ durationSeconds: 1 });
    const mockFile: Express.Multer.File = {
      buffer: validWav,
      mimetype: 'audio/wav',
      originalname: 'recording.wav',
      fieldname: 'audio',
      encoding: '7bit',
      size: validWav.length,
      destination: '',
      filename: '',
      path: '',
      stream: null as any,
    };

    it('rejects missing Idempotency-Key with 400 BadRequestException', async () => {
      await expect(
        service.submitAudio(1, 10, mockFile, undefined),
      ).rejects.toThrow(BadRequestException);
      await expect(service.submitAudio(1, 10, mockFile, '')).rejects.toThrow(
        'Thiếu header "Idempotency-Key" hợp lệ.',
      );
    });

    it('returns existing submission on duplicate Idempotency-Key without creating a new record', async () => {
      const existingDate = new Date();
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce({
        id: 99,
        status: 'PENDING',
        submittedAt: existingDate,
      });

      const response = await service.submitAudio(
        1,
        10,
        mockFile,
        'idemp-key-123',
      );

      expect(response).toEqual({
        submissionId: 99,
        status: 'PENDING',
        pollUrl: '/speaking/submissions/99',
        acceptedAt: existingDate.toISOString(),
        traceId: expect.any(String),
      });
      expect(mockPrisma.speakingSubmission.create).not.toHaveBeenCalled();
      expect(mockUploadService.putPrivateObjectAtKey).not.toHaveBeenCalled();
    });

    it('creates PENDING submission and returns 202 Accepted on valid new submission', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null);
      mockPrisma.speakingSubmission.count.mockResolvedValueOnce(0); // within daily limit
      mockPrisma.speakingExercise.findUnique.mockResolvedValueOnce({
        id: 1,
        title: 'Morning Meeting',
        targetText: 'Good morning everyone.',
      });

      const submittedAt = new Date();
      mockPrisma.speakingSubmission.create.mockResolvedValueOnce({
        id: 101,
        exerciseId: 1,
        userId: 10,
        status: 'PENDING',
        submittedAt,
      });

      const response = await service.submitAudio(
        1,
        10,
        mockFile,
        'idemp-key-fresh',
      );

      expect(response).toEqual({
        submissionId: 101,
        status: 'PENDING',
        pollUrl: '/speaking/submissions/101',
        acceptedAt: submittedAt.toISOString(),
        traceId: expect.any(String),
      });
      expect(mockUploadService.putPrivateObjectAtKey).toHaveBeenCalled();
      expect(mockWorker.triggerProcessing).toHaveBeenCalled();
    });

    it('rejects an exam recording past the daily exam limit', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null);
      // The record lookup, then the quota lookup: an exam exercise.
      mockPrisma.speakingExercise.findUnique
        .mockResolvedValueOnce({ id: 1 })
        .mockResolvedValueOnce({ practiceSet: { scope: 'EXAM_INTERNAL' } });
      mockPrisma.speakingSubmission.count.mockResolvedValueOnce(33); // at limit

      await expect(
        service.submitAudio(1, 10, mockFile, 'idemp-key-limit'),
      ).rejects.toThrow('giới hạn chấm bài Speaking trong đề thi');
    });

    it('a FAILED exam recording does not count toward the daily exam limit', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null);
      mockPrisma.speakingExercise.findUnique
        .mockResolvedValueOnce({ id: 1 })
        .mockResolvedValueOnce({ practiceSet: { scope: 'EXAM_INTERNAL' } });
      mockPrisma.speakingSubmission.count.mockClear();
      mockPrisma.speakingSubmission.count.mockResolvedValue(0);

      await service
        .submitAudio(1, 10, mockFile, 'idemp-key-failed-not-counted')
        .catch(() => undefined);

      // Never graded, so the system's failure does not use up the day's 33.
      expect(mockPrisma.speakingSubmission.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: 'FAILED' } }),
        }),
      );
    });

    it('practice has no fixed daily count of its own: the plan guard bounds it (owner 2026-11-13)', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null);
      mockPrisma.speakingExercise.findUnique.mockResolvedValueOnce({ id: 1 });
      mockPrisma.speakingSubmission.count.mockClear();

      await service
        .submitAudio(1, 10, mockFile, 'idemp-key-eleventh')
        .catch(() => undefined);

      // The practice path never counts today's submissions any more.
      expect(mockPrisma.speakingSubmission.count).not.toHaveBeenCalled();
    });

    it('returns HTTP 202 with PENDING status when BullMQ enqueue fails after DB commit, allowing polling while reconciliation recovers', async () => {
      process.env.SPEAKING_PIPELINE_MODE = 'bullmq';
      const submittedAt = new Date();

      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null); // No idempotent dup
      mockPrisma.speakingExercise.findUnique.mockResolvedValueOnce({ id: 1 });
      mockPrisma.speakingSubmission.count.mockResolvedValueOnce(0); // within quota
      mockPrisma.speakingSubmission.create.mockResolvedValueOnce({
        id: 777,
        exerciseId: 1,
        userId: 10,
        status: 'PENDING',
        submittedAt,
      });

      const mockQueueService = {
        enqueueSubmission: jest
          .fn()
          .mockRejectedValue(new Error('Redis connection timeout')),
      };

      const bullmqService = new SpeakingService(
        mockPrisma as unknown as PrismaService,
        mockAiService as unknown as AiService,
        mockUploadService as unknown as UploadService,
        mockWorker as unknown as any,
        mockQueueService as unknown as any,
      );

      // Submission must succeed with HTTP 202 Accepted payload
      const response = await bullmqService.submitAudio(
        1,
        10,
        mockFile,
        'idemp-key-enqueue-fail',
      );

      expect(response).toEqual({
        submissionId: 777,
        status: 'PENDING',
        pollUrl: '/speaking/submissions/777',
        acceptedAt: submittedAt.toISOString(),
        traceId: expect.any(String),
      });

      // User must be able to query submission status while waiting for reconciliation
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce({
        id: 777,
        userId: 10,
        status: 'PENDING',
        exerciseId: 1,
      });

      const polledStatus = await bullmqService.getSubmission(777, {
        id: 10,
        role: 'STUDENT',
      });
      expect(polledStatus.status).toBe('PENDING');

      delete process.env.SPEAKING_PIPELINE_MODE;
    });
  });

  describe('getSubmission & Ownership Protection', () => {
    it('throws NotFoundException if submission does not exist', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.getSubmission(999, { id: 10, role: 'STUDENT' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException if another student attempts to access submission', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce({
        id: 50,
        userId: 20, // Different user
      });

      await expect(
        service.getSubmission(50, { id: 10, role: 'STUDENT' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows owner to access submission and provides sanitized signed audio URL', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce({
        id: 50,
        userId: 10,
        exerciseId: 1,
        status: 'COMPLETED',
        overallScore: 8.5,
        audioKey: 'speaking_audio/rec.wav',
        audioUrl: 'https://r2.example.com/speaking_audio/rec.wav',
        submittedAt: new Date(),
        exercise: { title: 'Exercise 1' },
      });

      const result = await service.getSubmission(50, {
        id: 10,
        role: 'STUDENT',
      });
      expect(result.id).toBe(50);
      expect(result.audioUrl).toBe('https://signed-r2.example.com/audio');
      expect(mockUploadService.getRecordingDownloadUrl).toHaveBeenCalledWith(
        'speaking_audio/rec.wav',
        3600,
      );
    });

    it('allows administrator to access any user submission', async () => {
      mockPrisma.speakingSubmission.findUnique.mockResolvedValueOnce({
        id: 50,
        userId: 20,
        exerciseId: 1,
        status: 'COMPLETED',
        audioKey: 'speaking_audio/rec.wav',
      });

      const result = await service.getSubmission(50, { id: 1, role: 'ADMIN' });
      expect(result.id).toBe(50);
    });
  });

  describe('Neural TTS & SSML Escaping', () => {
    it('escapes XML/SSML characters correctly', () => {
      const escaped = service.escapeSsml('Tom & Jerry < "good" > \'day\'');
      expect(escaped).toBe(
        'Tom &amp; Jerry &lt; &quot;good&quot; &gt; &apos;day&apos;',
      );
    });

    it('rejects invalid accent', async () => {
      await expect(
        service.generateTts('Hello', 'AU' as any, 1),
      ).rejects.toThrow('không hợp lệ. Chỉ nhận US, UK');
    });

    it('rejects invalid speed rate', async () => {
      await expect(
        service.generateTts('Hello', 'US', 2.0 as any),
      ).rejects.toThrow('Tốc độ phát');
    });

    it('rejects empty text or text longer than 500 characters', async () => {
      await expect(service.generateTts('', 'US', 1)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.generateTts('a'.repeat(501), 'US', 1),
      ).rejects.toThrow('Nội dung vượt quá 500 ký tự.');
    });

    it('fails closed when Azure TTS credentials are unavailable', async () => {
      const previousKey = process.env.AZURE_SPEECH_KEY;
      const previousRegion = process.env.AZURE_SPEECH_REGION;
      delete process.env.AZURE_SPEECH_KEY;
      delete process.env.AZURE_SPEECH_REGION;

      try {
        await expect(service.generateTts('Hello', 'US', 1)).rejects.toThrow(
          ServiceUnavailableException,
        );
        // Stored audio comes from the store, approved entries first, in a
        // stable order, never a rejected one.
        expect(mockPrisma.dictionaryEntry.findFirst).toHaveBeenCalledWith({
          where: { headword: 'hello', status: { not: 'REJECTED' } },
          orderBy: [{ status: 'asc' }, { id: 'asc' }],
          select: { audioUs: true, audioUk: true },
        });
      } finally {
        if (previousKey) process.env.AZURE_SPEECH_KEY = previousKey;
        if (previousRegion) process.env.AZURE_SPEECH_REGION = previousRegion;
      }
    });
  });
});
