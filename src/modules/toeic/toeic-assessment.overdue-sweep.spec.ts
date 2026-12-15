import {
  ToeicAssessmentAttemptComponentStatus,
  ToeicAssessmentAttemptStatus,
} from '@prisma/client';
import { ToeicAssessmentService } from './toeic-assessment.service';

/**
 * Speaking & Writing and the 4-skill exam are driven by the page: a section
 * closes when the learner presses submit. A learner who leaves mid-section
 * used to leave it open for good. The sweep closes it at its deadline with
 * whatever the server already holds.
 */
describe('ToeicAssessmentService — closeOverdueSections', () => {
  let db: any;
  let writing: { gradeExamSubmissions: jest.Mock };
  let service: ToeicAssessmentService;

  const startedAt = new Date('2026-12-01T08:00:00Z');
  const now = new Date('2026-12-02T08:00:00Z');

  const component = (
    id: number,
    kind: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    assessmentAttemptId: 100,
    status: ToeicAssessmentAttemptComponentStatus.IN_PROGRESS,
    startedAt,
    toeicAttempt: null,
    assessmentComponent: {
      kind,
      speakingPracticeSetId: 'set-s',
      writingSetId: 9,
    },
    assessmentAttempt: { userId: 7, startedAt },
    ...overrides,
  });

  beforeEach(() => {
    writing = { gradeExamSubmissions: jest.fn().mockResolvedValue(undefined) };
    db = {
      $transaction: jest.fn((callback: (tx: any) => unknown) => callback(db)),
      toeicAssessmentAttemptComponent: {
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      toeicAssessmentAttempt: { update: jest.fn() },
      speakingSubmission: {
        findMany: jest.fn().mockResolvedValue([{ id: 31, exerciseId: 5 }]),
      },
      toeicAssessmentSpeakingSubmission: { createMany: jest.fn() },
      toeicWritingSet: {
        findUnique: jest.fn().mockResolvedValue({
          items: [
            { writingQuizId: 4, writingQuiz: { questions: [{ id: 40 }] } },
          ],
        }),
      },
      submission: {
        upsert: jest.fn(),
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 61, quizId: 4, score: null }]),
      },
      toeicAssessmentWritingSubmission: { createMany: jest.fn() },
    };
    service = new ToeicAssessmentService(db, {} as any, writing as any);
  });

  /** Sections of the parent as completeParentIfReady reads them. */
  const parentSections = (statuses: string[]) =>
    statuses.map((status) => ({
      status,
      assessmentComponent: { required: true },
    }));

  it('closes an overdue Speaking section at its deadline and links the recordings in its window', async () => {
    db.toeicAssessmentAttemptComponent.findMany
      .mockResolvedValueOnce([component(11, 'SPEAKING')])
      .mockResolvedValueOnce(parentSections(['COMPLETED', 'NOT_STARTED']));

    const result = await service.closeOverdueSections(now);

    expect(result).toEqual({ closed: 1, skipped: 0, failed: 0 });
    expect(
      db.toeicAssessmentSpeakingSubmission.createMany,
    ).toHaveBeenCalledWith({
      data: [{ attemptComponentId: 11, speakingSubmissionId: 31 }],
      skipDuplicates: true,
    });
    const claim =
      db.toeicAssessmentAttemptComponent.updateMany.mock.calls[0][0];
    expect(claim.where).toEqual({
      id: 11,
      status: ToeicAssessmentAttemptComponentStatus.IN_PROGRESS,
    });
    // Closed at the 20 minute mark, not when the sweep happened to run.
    const deadline = new Date('2026-12-01T08:20:00Z');
    expect(claim.data.submittedAt).toEqual(deadline);
    expect(claim.data.completedAt).toEqual(deadline);
    // A section is still open, so the session stays in progress.
    expect(db.toeicAssessmentAttempt.update).not.toHaveBeenCalled();
  });

  it('closes an overdue Writing section without inventing answers and grades what the database holds', async () => {
    db.toeicAssessmentAttemptComponent.findMany
      .mockResolvedValueOnce([component(12, 'WRITING')])
      .mockResolvedValueOnce(parentSections(['COMPLETED', 'COMPLETED']));

    const result = await service.closeOverdueSections(now);

    expect(result.closed).toBe(1);
    expect(db.submission.upsert).not.toHaveBeenCalled();
    expect(db.toeicAssessmentWritingSubmission.createMany).toHaveBeenCalledWith(
      {
        data: [{ attemptComponentId: 12, submissionId: 61 }],
        skipDuplicates: true,
      },
    );
    expect(writing.gradeExamSubmissions).toHaveBeenCalledWith([61]);
    const claim =
      db.toeicAssessmentAttemptComponent.updateMany.mock.calls[0][0];
    expect(claim.data.submittedAt).toEqual(new Date('2026-12-01T09:00:00Z'));
    // Every required section is done, so the session completes too.
    expect(db.toeicAssessmentAttempt.update).toHaveBeenCalledWith({
      where: { id: 100 },
      data: expect.objectContaining({
        status: ToeicAssessmentAttemptStatus.COMPLETED,
        submittedAt: new Date('2026-12-01T09:00:00Z'),
      }),
    });
  });

  it('closes a Listening & Reading section once its child attempt is submitted', async () => {
    const deadline = new Date('2026-12-01T10:00:00Z');
    db.toeicAssessmentAttemptComponent.findMany
      .mockResolvedValueOnce([
        component(13, 'LISTENING_READING', {
          toeicAttempt: { status: 'SUBMITTED', deadline },
        }),
      ])
      .mockResolvedValueOnce(parentSections(['COMPLETED', 'NOT_STARTED']));

    const result = await service.closeOverdueSections(now);

    expect(result.closed).toBe(1);
    expect(
      db.toeicAssessmentAttemptComponent.updateMany.mock.calls[0][0].data
        .submittedAt,
    ).toEqual(deadline);
    expect(db.speakingSubmission.findMany).not.toHaveBeenCalled();
  });

  it('leaves a Listening & Reading section alone while its child is still unsubmitted', async () => {
    db.toeicAssessmentAttemptComponent.findMany.mockResolvedValueOnce([
      component(13, 'LISTENING_READING', {
        toeicAttempt: {
          status: 'IN_PROGRESS',
          deadline: new Date('2026-12-01T10:00:00Z'),
        },
      }),
    ]);

    const result = await service.closeOverdueSections(now);

    expect(result).toEqual({ closed: 0, skipped: 1, failed: 0 });
    expect(
      db.toeicAssessmentAttemptComponent.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('leaves a section alone that is still inside its clock plus grace', async () => {
    const justInside = new Date('2026-12-01T08:20:30Z');
    db.toeicAssessmentAttemptComponent.findMany.mockResolvedValueOnce([
      component(11, 'SPEAKING'),
    ]);

    const result = await service.closeOverdueSections(justInside);

    expect(result).toEqual({ closed: 0, skipped: 1, failed: 0 });
    expect(
      db.toeicAssessmentAttemptComponent.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('does not touch a section the learner closed while the sweep was reading', async () => {
    db.toeicAssessmentAttemptComponent.findMany.mockResolvedValueOnce([
      component(11, 'SPEAKING'),
    ]);
    db.toeicAssessmentAttemptComponent.updateMany.mockResolvedValue({
      count: 0,
    });

    const result = await service.closeOverdueSections(now);

    expect(result).toEqual({ closed: 0, skipped: 1, failed: 0 });
    expect(
      db.toeicAssessmentSpeakingSubmission.createMany,
    ).not.toHaveBeenCalled();
  });

  it('keeps going when one section fails', async () => {
    db.toeicAssessmentAttemptComponent.findMany
      .mockResolvedValueOnce([
        component(11, 'SPEAKING'),
        component(12, 'WRITING'),
      ])
      .mockResolvedValueOnce(parentSections(['COMPLETED', 'COMPLETED']));
    db.speakingSubmission.findMany.mockRejectedValueOnce(new Error('boom'));

    const result = await service.closeOverdueSections(now);

    expect(result).toEqual({ closed: 1, skipped: 0, failed: 1 });
  });
});
