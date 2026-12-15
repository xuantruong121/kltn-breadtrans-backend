import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  TOEIC_PRODUCTIVE_PLAN_MESSAGE,
  toeicExamLock,
} from '../subscription/plan-limits';
import { SubscriptionService } from '../subscription/subscription.service';
import { summarizeAssessmentSkills } from './toeic-assessment-result';
import {
  attemptTimeSummary,
  COMPONENT_SECONDS,
  SECTION_GRACE_SECONDS,
  canContinueSession,
  isSectionOverdue,
  openSection,
  sectionCutoff,
  sectionEndsAt,
  sessionDeadline,
  timedSections,
} from './toeic-assessment-session';
import {
  reviewSpeakingTasks,
  reviewWritingTasks,
} from './toeic-assessment-review';
import {
  Prisma,
  QuizPublicationStatus,
  Role,
  SpeakingPracticeScope,
  ToeicAssessmentAttemptComponentStatus,
  ToeicAssessmentAttemptStatus,
  ToeicAssessmentComponentKind,
  ToeicAssessmentProductFamily,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { QuizContentAccessService } from '../quiz/quiz-content-access.service';
import { WritingService } from '../writing/writing.service';
import {
  CompleteToeicAssessmentComponentDto,
  CreateToeicAssessmentDto,
  SetToeicAssessmentComponentsDto,
  ToeicWritingAnswerDto,
  UpdateToeicAssessmentDto,
} from './toeic-assessment.dto';
import { notFoundIfGone } from '../../common/prisma/not-found-if-gone';

const FAMILY_KINDS: Record<
  ToeicAssessmentProductFamily,
  ToeicAssessmentComponentKind[]
> = {
  TOEIC_LR: [ToeicAssessmentComponentKind.LISTENING_READING],
  TOEIC_SW: [
    ToeicAssessmentComponentKind.SPEAKING,
    ToeicAssessmentComponentKind.WRITING,
  ],
  TOEIC_4_SKILLS: [
    ToeicAssessmentComponentKind.LISTENING_READING,
    ToeicAssessmentComponentKind.SPEAKING,
    ToeicAssessmentComponentKind.WRITING,
  ],
};

type ComponentInput = SetToeicAssessmentComponentsDto['components'][number];

@Injectable()
export class ToeicAssessmentService {
  constructor(
    private readonly db: PrismaService,
    private readonly quizAccess: QuizContentAccessService,
    private readonly writing: WritingService,
    @Optional() private readonly subscriptions?: SubscriptionService,
  ) {}

  /**
   * The plan that decides which exam families this learner may start
   * (plan-limits.ts). An admin is not limited; a learner whose plan cannot be
   * read is on Free.
   */
  private async examPlan(userId: number, role?: string) {
    if (role === Role.ADMIN) return 'PRO' as const;
    return (await this.subscriptions?.planCodeFor(userId)) ?? ('FREE' as const);
  }

  async listAdmin() {
    const assessments = await this.db.toeicAssessment.findMany({
      include: this.componentInclude(),
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    return Promise.all(
      assessments.map((assessment) => this.projectAdmin(assessment)),
    );
  }

  async listLearner(userId: number, role?: string) {
    const plan = await this.examPlan(userId, role);
    const assessments = await this.db.toeicAssessment.findMany({
      where: { publicationStatus: QuizPublicationStatus.PUBLISHED },
      include: this.componentInclude(),
      orderBy: { updatedAt: 'desc' },
    });
    const attempts = await this.db.toeicAssessmentAttempt.findMany({
      where: {
        userId,
        status: {
          in: [
            ToeicAssessmentAttemptStatus.IN_PROGRESS,
            ToeicAssessmentAttemptStatus.COMPLETED,
          ],
        },
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        assessmentId: true,
        status: true,
        startedAt: true,
        completedAt: true,
      },
    });
    const latest = new Map<number, (typeof attempts)[number]>();
    for (const attempt of attempts)
      if (!latest.has(attempt.assessmentId))
        latest.set(attempt.assessmentId, attempt);
    return Promise.all(
      assessments.map(async (assessment) => ({
        id: assessment.id,
        title: assessment.title,
        description: assessment.description,
        productFamily: assessment.productFamily,
        // Speaking & Writing and four-skill exams need Pro to start.
        ...toeicExamLock(assessment.productFamily, plan),
        version: assessment.version,
        components: await this.projectComponents(assessment.components),
        attempt: latest.get(assessment.id) ?? null,
      })),
    );
  }

  async getAdmin(id: number) {
    const assessment = await this.findAssessment(id);
    return this.projectAdmin(assessment);
  }

  async getLearnerDetail(id: number, userId: number, role?: string) {
    const assessment = await this.db.toeicAssessment.findFirst({
      where: { id, publicationStatus: QuizPublicationStatus.PUBLISHED },
      include: this.componentInclude(),
    });
    if (!assessment)
      throw new NotFoundException(
        'Không tìm thấy bài đánh giá TOEIC đã xuất bản',
      );
    const attempt = await this.db.toeicAssessmentAttempt.findFirst({
      where: { assessmentId: id, userId },
      orderBy: { updatedAt: 'desc' },
      include: this.attemptInclude(),
    });
    return {
      id: assessment.id,
      title: assessment.title,
      description: assessment.description,
      productFamily: assessment.productFamily,
      ...toeicExamLock(
        assessment.productFamily,
        await this.examPlan(userId, role),
      ),
      version: assessment.version,
      components: await this.projectComponents(assessment.components),
      attempt: attempt ? this.projectAttempt(attempt) : null,
    };
  }

  async create(dto: CreateToeicAssessmentDto, createdBy?: number) {
    const title = dto.title?.trim();
    if (!title)
      throw new BadRequestException('Tên bài đánh giá không được để trống');
    return this.db.toeicAssessment.create({
      data: {
        title,
        description: dto.description?.trim() || null,
        productFamily: dto.productFamily,
        createdBy: createdBy ?? null,
      },
      include: this.componentInclude(),
    });
  }

  async update(id: number, dto: UpdateToeicAssessmentDto) {
    const assessment = await this.findAssessment(id);
    this.assertDraft(assessment.publicationStatus);
    return this.db.toeicAssessment.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description?.trim() || null }
          : {}),
        ...(dto.productFamily !== undefined
          ? { productFamily: dto.productFamily }
          : {}),
      },
      include: this.componentInclude(),
    });
  }

  async setComponents(id: number, dto: SetToeicAssessmentComponentsDto) {
    const assessment = await this.findAssessment(id);
    this.assertDraft(assessment.publicationStatus);
    await this.assertNoAttempts(id);
    this.assertFamilyComponents(assessment.productFamily, dto.components);
    for (const component of dto.components)
      this.assertComponentSourceShape(component);
    await this.assertSourcesExist(dto.components);

    await this.db.$transaction(async (tx) => {
      await tx.toeicAssessmentComponent.deleteMany({
        where: { assessmentId: id },
      });
      await tx.toeicAssessmentComponent.createMany({
        data: dto.components.map((component) => ({
          assessmentId: id,
          kind: component.kind,
          order: component.order,
          required: component.required ?? true,
          lrExamSetId: component.lrExamSetId ?? null,
          speakingPracticeSetId: component.speakingPracticeSetId ?? null,
          writingSetId: component.writingSetId ?? null,
        })),
      });
    });
    return this.getAdmin(id);
  }

  async publish(id: number) {
    const assessment = await this.findAssessment(id);
    this.assertDraft(assessment.publicationStatus);
    await this.assertPublishable(assessment);
    return this.db.toeicAssessment.update({
      where: { id },
      data: { publicationStatus: QuizPublicationStatus.PUBLISHED },
      include: this.componentInclude(),
    });
  }

  async unpublish(id: number) {
    await this.findAssessment(id);
    if (
      await this.db.toeicAssessmentAttempt.count({
        where: { assessmentId: id },
      })
    ) {
      throw new ConflictException(
        'Bài đánh giá đã có lịch sử; hãy tạo phiên bản mới thay vì gỡ xuất bản',
      );
    }
    return this.db.toeicAssessment.update({
      where: { id },
      data: { publicationStatus: QuizPublicationStatus.DRAFT },
      include: this.componentInclude(),
    });
  }

  async startAttempt(
    assessmentId: number,
    userId: number,
    idempotencyKey?: string,
    role?: string,
  ) {
    return notFoundIfGone(
      this.startAttemptOnce(assessmentId, userId, idempotencyKey, role),
      'Không tìm thấy đề thi.',
    );
  }

  private async startAttemptOnce(
    assessmentId: number,
    userId: number,
    idempotencyKey?: string,
    role?: string,
  ) {
    const assessment = await this.getPublishedAssessment(assessmentId);
    // A new session of a Speaking & Writing or four-skill exam needs Pro.
    // Sessions already started, and their results, stay open.
    if (
      toeicExamLock(assessment.productFamily, await this.examPlan(userId, role))
        .isLocked
    )
      throw new ForbiddenException({
        message: TOEIC_PRODUCTIVE_PLAN_MESSAGE,
        requiredPlan: 'PRO',
      });
    await this.assertLearnerEntitlements(assessment, userId);
    const key = idempotencyKey?.trim() || null;

    const attemptId = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`toeic-assessment:${assessmentId}:${userId}`}))`;
      if (key) {
        const sameKey = await tx.toeicAssessmentAttempt.findFirst({
          where: { assessmentId, userId, idempotencyKey: key },
        });
        if (sameKey) return sameKey.id;
      }
      // Start is always a new session. An unfinished one stays as it is, and
      // the room offers to go back to it; see previousSession.
      const created = await tx.toeicAssessmentAttempt.create({
        data: {
          assessmentId,
          userId,
          idempotencyKey: key,
          components: {
            create: assessment.components.map((component) => ({
              assessmentComponentId: component.id,
            })),
          },
        },
      });
      return created.id;
    });
    return this.getAttempt(attemptId, userId);
  }

  async getAttempt(attemptId: number, userId: number) {
    const attempt = await this.db.toeicAssessmentAttempt.findUnique({
      where: { id: attemptId },
      include: this.attemptInclude(),
    });
    if (!attempt)
      throw new NotFoundException('Không tìm thấy lượt làm bài đánh giá');
    if (attempt.userId !== userId)
      throw new ForbiddenException(
        'Bạn không có quyền truy cập lượt làm bài này',
      );
    const projected = this.projectAttempt(attempt);
    // Submissions are linked only when the section completes, so while it is
    // open the work done is read the same way completion selects it: this
    // learner's submissions of the section's tasks since it started.
    for (const component of projected.components) {
      if (component.status === 'COMPLETED') continue;
      const row = attempt.components.find((c: any) => c.id === component.id);
      const since = row?.startedAt ?? attempt.startedAt;
      if (component.kind === 'SPEAKING') {
        const takes = await this.db.speakingSubmission.findMany({
          where: {
            userId,
            exerciseId: { in: component.speakingExerciseIds },
            status: { not: 'FAILED' },
            submittedAt: { gte: since },
          },
          select: { exerciseId: true },
        });
        component.speakingTakes = component.speakingExerciseIds
          .map((exerciseId: number) => ({
            exerciseId,
            takes: takes.filter((take) => take.exerciseId === exerciseId)
              .length,
          }))
          .filter((item: { takes: number }) => item.takes > 0);
      }
      if (component.kind !== 'WRITING' || component.writingQuizIds.length === 0)
        continue;
      const submissions = await this.db.submission.findMany({
        where: {
          userId,
          quizId: { in: component.writingQuizIds },
          submittedAt: { gte: since },
        },
        select: {
          quizId: true,
          score: true,
          results: { select: { score: true } },
        },
      });
      component.writtenQuizIds = [
        ...new Set(
          submissions
            .filter(
              (s) =>
                s.score !== null || s.results.some((r) => r.score !== null),
            )
            .map((s) => s.quizId),
        ),
      ];
    }
    return {
      ...projected,
      previousSession: await this.previousSession(attempt),
    };
  }

  /**
   * The newest other unfinished session of this exam that still has time, for
   * the Khôi phục button inside the room.
   */
  private async previousSession(attempt: {
    id: number;
    assessmentId: number;
    userId: number;
    status: string;
  }) {
    if (attempt.status !== ToeicAssessmentAttemptStatus.IN_PROGRESS)
      return null;
    const others = await this.db.toeicAssessmentAttempt.findMany({
      where: {
        assessmentId: attempt.assessmentId,
        userId: attempt.userId,
        status: ToeicAssessmentAttemptStatus.IN_PROGRESS,
        id: { not: attempt.id },
      },
      orderBy: { id: 'desc' },
      // A session older than these has run out if they have.
      take: 5,
      include: {
        components: {
          orderBy: { assessmentComponent: { order: 'asc' as const } },
          include: {
            assessmentComponent: { include: { lrExamSet: true } },
            toeicAttempt: true,
          },
        },
      },
    });
    const now = new Date();
    const other = others.find((item) =>
      canContinueSession(item.components, now),
    );
    if (!other) return null;
    const lrSource = other.components.find(
      (item) => item.assessmentComponent.lrExamSet,
    )?.assessmentComponent.lrExamSet;
    return {
      id: other.id,
      startedAt: other.startedAt,
      sectionKind:
        openSection(other.components)?.assessmentComponent.kind ?? null,
      deadlineAt: sessionDeadline(other.components),
      totalRemainingSeconds: attemptTimeSummary(
        timedSections(other.components, lrSource?.durationSeconds),
        now,
      ).totalRemainingSeconds,
    };
  }

  /**
   * Per-task result review of an attempt: the stored grade of every Speaking
   * and Writing task plus the child L&R attempt id. Read-only: grading is
   * never started or retried from here.
   */
  async getAttemptReview(attemptId: number, userId: number) {
    const attempt = await this.getOwnedAttempt(attemptId, userId);
    const sources = (attempt.assessment as any).components ?? [];
    const components = await Promise.all(
      attempt.components.map(async (component: any) => {
        const kind = component.assessmentComponent.kind;
        const source = sources.find(
          (c: any) => c.id === component.assessmentComponentId,
        );
        const base = {
          id: component.id,
          kind,
          order: component.assessmentComponent.order,
          status: component.status,
          startedAt: component.startedAt,
          completedAt: component.completedAt,
        };
        if (kind === 'LISTENING_READING')
          return {
            ...base,
            childAttemptId: component.toeicAttemptId ?? null,
            childStatus: component.toeicAttempt?.status ?? null,
          };
        // A completed section reviews exactly the submissions linked to it;
        // an open one shows this learner's work since the section started.
        const since = component.startedAt ?? attempt.startedAt;
        if (kind === 'SPEAKING') {
          const exercises = source?.speakingPracticeSet?.exercises ?? [];
          const rows = component.speakingSubmissions?.length
            ? component.speakingSubmissions.map(
                (l: any) => l.speakingSubmission,
              )
            : since
              ? await this.db.speakingSubmission.findMany({
                  where: {
                    userId,
                    exerciseId: { in: exercises.map((e: any) => e.id) },
                    submittedAt: { gte: since },
                  },
                })
              : [];
          return { ...base, tasks: reviewSpeakingTasks(exercises, rows) };
        }
        const items = source?.writingSet?.items ?? [];
        const rows = component.writingSubmissions?.length
          ? component.writingSubmissions.map((l: any) => l.submission)
          : since
            ? await this.db.submission.findMany({
                where: {
                  userId,
                  quizId: { in: items.map((i: any) => i.writingQuizId) },
                  submittedAt: { gte: since },
                },
              })
            : [];
        return { ...base, tasks: reviewWritingTasks(items, rows) };
      }),
    );
    return {
      id: attempt.id,
      assessmentId: attempt.assessmentId,
      assessment: {
        id: attempt.assessment.id,
        title: attempt.assessment.title,
        productFamily: attempt.assessment.productFamily,
      },
      status: attempt.status,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
      skills: summarizeAssessmentSkills(attempt.components),
      components,
    };
  }

  async startComponent(attemptId: number, componentId: number, userId: number) {
    return notFoundIfGone(
      this.startComponentOnce(attemptId, componentId, userId),
      'Không tìm thấy đề thi.',
    );
  }

  private async startComponentOnce(
    attemptId: number,
    componentId: number,
    userId: number,
  ) {
    const attempt = await this.getOwnedAttempt(attemptId, userId);
    const state = attempt.components.find(
      (item) => item.assessmentComponentId === componentId,
    );
    if (!state)
      throw new NotFoundException('Component không thuộc lượt làm bài này');
    if (attempt.status === ToeicAssessmentAttemptStatus.COMPLETED)
      return this.getAttempt(attemptId, userId);

    const component = await this.db.toeicAssessmentComponent.findUnique({
      where: { id: componentId },
    });
    if (!component) throw new NotFoundException('Không tìm thấy component');
    // An exam runs in order: a section opens only after the ones before it.
    if (
      attempt.components.some(
        (item) =>
          item.assessmentComponent.order < component.order &&
          item.status !== ToeicAssessmentAttemptComponentStatus.COMPLETED,
      )
    )
      throw new ConflictException('Cần nộp phần trước khi sang phần này');
    const assessment = await this.getAssessmentOfAttempt(attempt.assessmentId);
    await this.assertLearnerEntitlements(assessment, userId);

    await this.db.$transaction(async (tx) => {
      const current = await tx.toeicAssessmentAttemptComponent.findUnique({
        where: { id: state.id },
      });
      if (
        !current ||
        current.status === ToeicAssessmentAttemptComponentStatus.COMPLETED
      )
        return;
      const data: Prisma.ToeicAssessmentAttemptComponentUpdateInput = {
        status: ToeicAssessmentAttemptComponentStatus.IN_PROGRESS,
        startedAt: current.startedAt ?? new Date(),
      };
      if (
        component.kind === ToeicAssessmentComponentKind.LISTENING_READING &&
        !current.toeicAttemptId
      ) {
        const source = await tx.toeicExamSet.findUnique({
          where: { id: component.lrExamSetId! },
        });
        if (!source || source.publicationStatus === QuizPublicationStatus.DRAFT)
          throw new BadRequestException('Nguồn L&R chưa sẵn sàng');
        const child = await tx.toeicAttempt.create({
          data: {
            userId,
            examId: source.id,
            mode: 'FULL_TEST',
            status: 'PENDING_START',
            durationSeconds: source.durationSeconds,
          },
        });
        data.toeicAttempt = { connect: { id: child.id } };
      }
      await tx.toeicAssessmentAttemptComponent.update({
        where: { id: current.id },
        data,
      });
    });
    return this.getAttempt(attemptId, userId);
  }

  async completeComponent(
    attemptId: number,
    componentId: number,
    userId: number,
    dto: CompleteToeicAssessmentComponentDto,
  ) {
    const attempt = await this.getOwnedAttempt(attemptId, userId);
    const state = attempt.components.find(
      (item) => item.assessmentComponentId === componentId,
    );
    if (!state)
      throw new NotFoundException('Component không thuộc lượt làm bài này');
    if (state.status === ToeicAssessmentAttemptComponentStatus.COMPLETED)
      return this.getAttempt(attemptId, userId);
    const component = await this.db.toeicAssessmentComponent.findUnique({
      where: { id: componentId },
    });
    if (!component) throw new NotFoundException('Không tìm thấy component');

    // Speaking and Writing answers count until the section's clock ends,
    // plus a short margin for the request in flight.
    const cutoff = sectionCutoff(component.kind, state.startedAt);
    const late = cutoff !== null && Date.now() > cutoff.getTime();
    let ungraded: number[] = [];
    await this.db.$transaction(async (tx) => {
      if (component.kind === ToeicAssessmentComponentKind.LISTENING_READING) {
        if (!state.toeicAttemptId)
          throw new BadRequestException('Component L&R chưa được khởi tạo');
        const child = await tx.toeicAttempt.findUnique({
          where: { id: state.toeicAttemptId },
        });
        if (!child || child.userId !== userId || child.status !== 'SUBMITTED')
          throw new BadRequestException('Bài L&R chưa được nộp hoàn tất');
      } else if (component.kind === ToeicAssessmentComponentKind.SPEAKING) {
        await this.attachSpeakingSubmissions(
          tx,
          state.id,
          component.speakingPracticeSetId!,
          userId,
          state.startedAt ?? attempt.startedAt,
          cutoff,
        );
      } else {
        ungraded = await this.attachWritingAnswers(
          tx,
          state.id,
          component.writingSetId!,
          userId,
          // Answers sent after the clock ran out are not stored.
          late ? [] : (dto.writingAnswers ?? []),
          state.startedAt ?? attempt.startedAt,
          cutoff,
        );
      }
      await tx.toeicAssessmentAttemptComponent.update({
        where: { id: state.id },
        data: {
          status: ToeicAssessmentAttemptComponentStatus.COMPLETED,
          submittedAt: new Date(),
          completedAt: new Date(),
        },
      });
      await this.completeParentIfReady(tx, attemptId);
    });
    // The answers are safe in the database; the learner does not wait for the
    // grades, and the system job retries any that fail here.
    void this.writing.gradeExamSubmissions(ungraded).catch(() => undefined);
    return this.getAttempt(attemptId, userId);
  }

  /**
   * Background sweep for sections left running past their clock: the learner
   * closed the browser and never pressed submit. Each one closes at its own
   * deadline with what the server already holds: Speaking links the
   * recordings made inside the window, Writing links the answers already
   * stored (the page keeps a draft only in the browser, so nothing is
   * invented), Listening & Reading needs its child attempt already submitted
   * (the attempt sweep runs first). When every required section is done the
   * session completes too. One failing section does not stop the rest.
   */
  async closeOverdueSections(now: Date = new Date(), limit = 50) {
    const timed = [
      ToeicAssessmentComponentKind.SPEAKING,
      ToeicAssessmentComponentKind.WRITING,
    ].map((kind) => ({
      assessmentComponent: { kind },
      startedAt: {
        lte: new Date(
          now.getTime() -
            ((COMPONENT_SECONDS[kind] ?? 0) + SECTION_GRACE_SECONDS) * 1000,
        ),
      },
    }));
    const candidates = await this.db.toeicAssessmentAttemptComponent.findMany({
      where: {
        status: ToeicAssessmentAttemptComponentStatus.IN_PROGRESS,
        assessmentAttempt: { status: ToeicAssessmentAttemptStatus.IN_PROGRESS },
        OR: [
          ...timed,
          {
            assessmentComponent: {
              kind: ToeicAssessmentComponentKind.LISTENING_READING,
            },
            toeicAttempt: { deadline: { lte: now } },
          },
        ],
      },
      orderBy: { startedAt: 'asc' },
      take: limit,
      include: {
        assessmentComponent: true,
        toeicAttempt: { select: { status: true, deadline: true } },
        assessmentAttempt: { select: { userId: true, startedAt: true } },
      },
    });
    const result = { closed: 0, skipped: 0, failed: 0 };
    for (const state of candidates) {
      const kind = state.assessmentComponent.kind;
      const endsAt = sectionEndsAt(state);
      // Listening & Reading closes only after its child attempt is submitted;
      // isSectionOverdue also accepts an unsubmitted child, so check it here.
      const childReady =
        kind !== ToeicAssessmentComponentKind.LISTENING_READING ||
        state.toeicAttempt?.status === 'SUBMITTED';
      if (!endsAt || !childReady || !isSectionOverdue(state, now)) {
        result.skipped++;
        continue;
      }
      try {
        let claimed = false;
        let ungraded: number[] = [];
        await this.db.$transaction(async (tx) => {
          // Claim first: a learner who closes the section at the same moment
          // wins, and the sweep leaves it alone.
          const claim = await tx.toeicAssessmentAttemptComponent.updateMany({
            where: {
              id: state.id,
              status: ToeicAssessmentAttemptComponentStatus.IN_PROGRESS,
            },
            data: {
              status: ToeicAssessmentAttemptComponentStatus.COMPLETED,
              submittedAt: endsAt,
              completedAt: endsAt,
            },
          });
          if (claim.count === 0) return;
          claimed = true;
          const userId = state.assessmentAttempt.userId;
          const opened = state.startedAt ?? state.assessmentAttempt.startedAt;
          const cutoff = sectionCutoff(kind, state.startedAt);
          if (kind === ToeicAssessmentComponentKind.SPEAKING) {
            await this.attachSpeakingSubmissions(
              tx,
              state.id,
              state.assessmentComponent.speakingPracticeSetId!,
              userId,
              opened,
              cutoff,
            );
          } else if (kind === ToeicAssessmentComponentKind.WRITING) {
            ungraded = await this.attachWritingAnswers(
              tx,
              state.id,
              state.assessmentComponent.writingSetId!,
              userId,
              [],
              opened,
              cutoff,
            );
          }
          await this.completeParentIfReady(
            tx,
            state.assessmentAttemptId,
            endsAt,
          );
        });
        if (!claimed) {
          result.skipped++;
          continue;
        }
        result.closed++;
        if (ungraded.length > 0)
          void this.writing
            .gradeExamSubmissions(ungraded)
            .catch(() => undefined);
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  async history(userId: number) {
    const attempts = await this.db.toeicAssessmentAttempt.findMany({
      where: { userId },
      orderBy: { startedAt: 'desc' },
      include: this.attemptInclude(),
    });
    // A session left behind that ran out can never be continued or finished.
    const now = new Date();
    return attempts
      .filter(
        (attempt) =>
          attempt.status === ToeicAssessmentAttemptStatus.COMPLETED ||
          canContinueSession(attempt.components, now),
      )
      .map((attempt) => this.projectAttempt(attempt));
  }

  private componentInclude(): Prisma.ToeicAssessmentInclude {
    return {
      components: {
        orderBy: { order: 'asc' as const },
        include: {
          lrExamSet: true,
          speakingPracticeSet: {
            include: {
              exercises: {
                orderBy: [{ order: 'asc' }, { id: 'asc' }],
                include: { stimulus: { select: { kind: true } } },
              },
            },
          },
          writingSet: {
            include: {
              items: {
                include: { writingQuiz: true },
                orderBy: { order: 'asc' as const },
              },
            },
          },
        },
      },
    };
  }

  private attemptInclude() {
    return {
      assessment: { include: this.componentInclude() },
      components: {
        orderBy: { assessmentComponent: { order: 'asc' as const } },
        include: {
          assessmentComponent: true,
          toeicAttempt: true,
          speakingSubmissions: { include: { speakingSubmission: true } },
          writingSubmissions: {
            include: { submission: { include: { results: true } } },
          },
        },
      },
    } as const;
  }

  private async findAssessment(id: number) {
    const assessment = await this.db.toeicAssessment.findUnique({
      where: { id },
      include: this.componentInclude(),
    });
    if (!assessment)
      throw new NotFoundException('Không tìm thấy bài đánh giá TOEIC');
    return assessment;
  }

  private async getPublishedAssessment(id: number) {
    const assessment = await this.findAssessment(id);
    if (assessment.publicationStatus !== QuizPublicationStatus.PUBLISHED)
      throw new NotFoundException('Bài đánh giá chưa được xuất bản');
    await this.assertPublishable(assessment);
    return assessment;
  }

  /**
   * An attempt already started may finish after its exam, or the L&R part it
   * reuses, stops being offered. Only new attempts need a publishable exam.
   */
  private async getAssessmentOfAttempt(id: number) {
    const assessment = await this.findAssessment(id);
    if (assessment.publicationStatus === QuizPublicationStatus.DRAFT)
      throw new NotFoundException('Bài đánh giá chưa được xuất bản');
    return assessment;
  }

  private async getOwnedAttempt(id: number, userId: number) {
    const attempt = await this.db.toeicAssessmentAttempt.findUnique({
      where: { id },
      include: this.attemptInclude(),
    });
    if (!attempt)
      throw new NotFoundException('Không tìm thấy lượt làm bài đánh giá');
    if (attempt.userId !== userId)
      throw new ForbiddenException(
        'Bạn không có quyền truy cập lượt làm bài này',
      );
    return attempt;
  }

  private assertDraft(status: QuizPublicationStatus) {
    if (status !== QuizPublicationStatus.DRAFT)
      throw new ConflictException(
        'Chỉ được chỉnh sửa composition ở trạng thái DRAFT',
      );
  }

  private async assertNoAttempts(id: number) {
    if (
      await this.db.toeicAssessmentAttempt.count({
        where: { assessmentId: id },
      })
    ) {
      throw new ConflictException(
        'Composition đã có lịch sử; không thể thay thế component',
      );
    }
  }

  private assertFamilyComponents(
    family: ToeicAssessmentProductFamily,
    components: ComponentInput[],
  ) {
    const expected = FAMILY_KINDS[family];
    const actual = [...components]
      .sort((a, b) => a.order - b.order)
      .map((component) => component.kind);
    if (
      actual.length !== expected.length ||
      actual.some((kind, index) => kind !== expected[index])
    ) {
      throw new BadRequestException(
        `Product family ${family} yêu cầu đúng component: ${expected.join(', ')}`,
      );
    }
    const orders = [...components]
      .sort((a, b) => a.order - b.order)
      .map((component) => component.order);
    if (orders.some((order, index) => order !== index + 1))
      throw new BadRequestException('Thứ tự component phải liên tục từ 1');
  }

  private assertComponentSourceShape(component: ComponentInput) {
    const sources = [
      component.lrExamSetId,
      component.speakingPracticeSetId,
      component.writingSetId,
    ].filter((value) => value !== undefined && value !== null);
    if (sources.length !== 1)
      throw new BadRequestException(
        'Mỗi component phải có đúng một nguồn authoritative',
      );
    if (
      component.kind === ToeicAssessmentComponentKind.LISTENING_READING &&
      component.lrExamSetId === undefined
    )
      throw new BadRequestException('L&R cần lrExamSetId');
    if (
      component.kind === ToeicAssessmentComponentKind.SPEAKING &&
      component.speakingPracticeSetId === undefined
    )
      throw new BadRequestException('Speaking cần speakingPracticeSetId');
    if (
      component.kind === ToeicAssessmentComponentKind.WRITING &&
      component.writingSetId === undefined
    )
      throw new BadRequestException('Writing cần writingSetId');
  }

  private async assertSourcesExist(components: ComponentInput[]) {
    for (const component of components) {
      if (
        component.lrExamSetId &&
        !(await this.db.toeicExamSet.findUnique({
          where: { id: component.lrExamSetId },
          select: { id: true },
        }))
      )
        throw new BadRequestException('Không tìm thấy nguồn L&R');
      if (component.speakingPracticeSetId) {
        const speakingSource = await this.db.speakingPracticeSet.findUnique({
          where: { id: component.speakingPracticeSetId },
          select: { id: true, scope: true },
        });
        if (!speakingSource)
          throw new BadRequestException('Không tìm thấy nguồn Speaking');
        // Standalone Skill Practice content (SKILL_PRACTICE) is open for
        // free learner practice and must never become the authoritative,
        // scored component of a TOEIC assessment — only EXAM_INTERNAL sets
        // are reserved/ring-fenced for exam composition.
        if (speakingSource.scope !== SpeakingPracticeScope.EXAM_INTERNAL)
          throw new BadRequestException(
            'Nguồn Speaking phải là nội dung dành riêng cho đề thi (EXAM_INTERNAL), không được dùng bộ luyện tập kỹ năng độc lập.',
          );
      }
      if (
        component.writingSetId &&
        !(await this.db.toeicWritingSet.findUnique({
          where: { id: component.writingSetId },
          select: { id: true },
        }))
      )
        throw new BadRequestException('Không tìm thấy Writing Set');
    }
  }

  private async assertPublishable(assessment: {
    productFamily: ToeicAssessmentProductFamily;
    components: any[];
  }) {
    this.assertFamilyComponents(
      assessment.productFamily,
      assessment.components.map((component) => ({
        ...component,
        required: component.required,
      })),
    );
    for (const component of assessment.components) {
      const readiness = await this.componentReadiness(component);
      if (!readiness.ready)
        throw new ConflictException(
          `Component #${component.order} chưa sẵn sàng: ${readiness.reason}`,
        );
    }
  }

  private async componentReadiness(component: any) {
    if (component.kind === ToeicAssessmentComponentKind.LISTENING_READING) {
      const source = component.lrExamSet?.groups
        ? component.lrExamSet
        : await this.db.toeicExamSet.findUnique({
            where: { id: component.lrExamSetId },
            include: {
              groups: { include: { questions: { select: { id: true } } } },
            },
          });
      const questionCount =
        source?.groups?.reduce(
          (total: number, group: any) => total + group.questions.length,
          0,
        ) ?? 0;
      return {
        ready:
          source?.publicationStatus === QuizPublicationStatus.PUBLISHED &&
          questionCount > 0,
        sourceTitle: source?.title ?? null,
        // Learner detail renders the real size of each component, so the count
        // is reported here instead of being hardcoded in the frontend.
        itemCount: questionCount,
        reason: !source
          ? 'Thiếu nguồn'
          : source.publicationStatus !== QuizPublicationStatus.PUBLISHED
            ? 'Nguồn chưa PUBLISHED'
            : questionCount === 0
              ? 'Nguồn chưa có câu hỏi'
              : null,
      };
    }
    if (component.kind === ToeicAssessmentComponentKind.SPEAKING) {
      const source = component.speakingPracticeSet?.exercises
        ? component.speakingPracticeSet
        : await this.db.speakingPracticeSet.findUnique({
            where: { id: component.speakingPracticeSetId },
            include: {
              exercises: {
                select: {
                  id: true,
                  title: true,
                  targetText: true,
                  taskType: true,
                  order: true,
                  imageUrl: true,
                  stimulusId: true,
                  stimulus: { select: { kind: true } },
                  publicationStatus: true,
                },
              },
            },
          });
      const exercises = source?.exercises ?? [];
      const coverage = this.speakingCoverage(exercises);
      const allPublished =
        exercises.length > 0 &&
        exercises.every(
          (exercise: any) =>
            exercise.publicationStatus === QuizPublicationStatus.PUBLISHED,
        );
      const valid =
        coverage.total === 11 &&
        coverage.readAloud === 2 &&
        coverage.describePicture === 2 &&
        coverage.respondToQuestions === 3 &&
        coverage.respondUsingInformation === 3 &&
        coverage.expressOpinion === 1 &&
        coverage.authoritativeOrderReady &&
        coverage.slotTaskTypesReady &&
        coverage.describePictureMediaReady &&
        coverage.sharedInformationStimulusReady;
      return {
        ready:
          source?.publicationStatus === QuizPublicationStatus.PUBLISHED &&
          allPublished &&
          valid,
        sourceTitle: source?.title ?? null,
        itemCount: exercises.length,
        coverage,
        reason: !source
          ? 'Thiếu nguồn'
          : source.publicationStatus !== QuizPublicationStatus.PUBLISHED
            ? 'Nguồn chưa PUBLISHED'
            : !allPublished
              ? 'Có exercise chưa PUBLISHED'
              : !valid
                ? 'Thiếu coverage TOEIC Speaking 1–11'
                : null,
      };
    }
    const source =
      component.writingSet ??
      (await this.db.toeicWritingSet.findUnique({
        where: { id: component.writingSetId },
        include: {
          items: {
            include: {
              writingQuiz: { select: { id: true, publicationStatus: true } },
            },
          },
        },
      }));
    const valid =
      source?.publicationStatus === QuizPublicationStatus.PUBLISHED &&
      source.items.length === 8 &&
      source.items.every(
        (item: any) =>
          item.writingQuiz.publicationStatus ===
          QuizPublicationStatus.PUBLISHED,
      );
    return {
      ready: valid,
      sourceTitle: source?.title ?? null,
      itemCount: source?.items.length ?? 0,
      reason: !source
        ? 'Thiếu Writing Set'
        : source.publicationStatus !== QuizPublicationStatus.PUBLISHED
          ? 'Writing Set chưa PUBLISHED'
          : source.items.length !== 8
            ? 'Writing Set cần đúng 8 task'
            : !valid
              ? 'Có writing source chưa PUBLISHED'
              : null,
    };
  }

  private speakingCoverage(
    exercises: Array<{
      order?: number | null;
      taskType?: string | null;
      targetText: string;
      imageUrl?: string | null;
      stimulusId?: number | null;
      stimulus?: { kind: string } | null;
    }>,
  ) {
    const expectedTaskTypes = [
      'READ_ALOUD',
      'READ_ALOUD',
      'DESCRIBE_PICTURE',
      'DESCRIBE_PICTURE',
      'RESPOND_TO_QUESTION',
      'RESPOND_TO_QUESTION',
      'RESPOND_TO_QUESTION',
      'RESPOND_USING_INFORMATION',
      'RESPOND_USING_INFORMATION',
      'RESPOND_USING_INFORMATION',
      'EXPRESS_OPINION',
    ];
    const ordered = exercises
      .slice()
      .sort(
        (a, b) =>
          (a.order ?? Number.MAX_SAFE_INTEGER) -
          (b.order ?? Number.MAX_SAFE_INTEGER),
      );
    const authoritativeOrderReady =
      exercises.length === expectedTaskTypes.length &&
      ordered.every((exercise, index) => exercise.order === index + 1);
    const count = (taskType: string) =>
      exercises.filter((exercise) => exercise.taskType === taskType).length;
    const informationExercises = exercises.filter(
      (exercise) => exercise.taskType === 'RESPOND_USING_INFORMATION',
    );
    const informationStimulusIds = [
      ...new Set(informationExercises.map((exercise) => exercise.stimulusId)),
    ];
    return {
      total: exercises.length,
      readAloud: count('READ_ALOUD'),
      describePicture: count('DESCRIBE_PICTURE'),
      respondToQuestions: count('RESPOND_TO_QUESTION'),
      respondUsingInformation: count('RESPOND_USING_INFORMATION'),
      expressOpinion: count('EXPRESS_OPINION'),
      authoritativeOrderReady,
      slotTaskTypesReady:
        authoritativeOrderReady &&
        ordered.every(
          (exercise, index) => exercise.taskType === expectedTaskTypes[index],
        ),
      describePictureMediaReady: exercises
        .filter((exercise) => exercise.taskType === 'DESCRIBE_PICTURE')
        .every((exercise) => Boolean(exercise.imageUrl?.trim())),
      sharedInformationStimulusReady:
        informationExercises.length === 3 &&
        informationStimulusIds.length === 1 &&
        informationStimulusIds[0] != null &&
        informationExercises.every(
          (exercise) => exercise.stimulus?.kind === 'INFORMATION',
        ),
    };
  }

  private async projectAdmin(assessment: any) {
    return {
      id: assessment.id,
      title: assessment.title,
      description: assessment.description,
      productFamily: assessment.productFamily,
      publicationStatus: assessment.publicationStatus,
      version: assessment.version,
      examId: assessment.examId ?? null,
      components: await this.projectComponents(assessment.components),
      readiness: await Promise.all(
        assessment.components.map((component: any) =>
          this.componentReadiness(component),
        ),
      ),
    };
  }

  private async projectComponents(components: any[]) {
    return Promise.all(
      components.map(async (component) => {
        const readiness = await this.componentReadiness(component);
        return {
          id: component.id,
          kind: component.kind,
          order: component.order,
          required: component.required,
          sourceId:
            component.lrExamSetId ??
            component.speakingPracticeSetId ??
            component.writingSetId,
          sourceTitle: readiness.sourceTitle ?? null,
          itemCount: readiness.itemCount ?? null,
          readiness,
        };
      }),
    );
  }

  private projectAttempt(attempt: any) {
    const assessmentSources = attempt.assessment?.components ?? [];
    const lrSourceSeconds = assessmentSources.find(
      (candidate: any) => candidate.lrExamSet,
    )?.lrExamSet?.durationSeconds;
    // Each section keeps its own limit; the exam total is their sum.
    const timed = timedSections(attempt.components, lrSourceSeconds);
    const components = attempt.components.map((component: any, i: number) => {
      const source = assessmentSources.find(
        (candidate: any) => candidate.id === component.assessmentComponentId,
      );
      return {
        id: component.id,
        assessmentComponentId: component.assessmentComponentId,
        kind: component.assessmentComponent.kind,
        order: component.assessmentComponent.order,
        status: component.status,
        timeLimitSeconds: timed[i].limitSeconds,
        deadlineAt: timed[i].deadlineAt,
        sourceId:
          source?.lrExamSetId ??
          source?.speakingPracticeSetId ??
          source?.writingSetId ??
          null,
        speakingExerciseIds:
          source?.speakingPracticeSet?.exercises?.map((item: any) => item.id) ??
          [],
        writingQuizIds:
          source?.writingSet?.items?.map((item: any) => item.writingQuizId) ??
          [],
        childAttemptId: component.toeicAttemptId ?? null,
        childStatus: component.toeicAttempt?.status ?? null,
        // Recordings kept per task while the section is open; see getAttempt.
        speakingTakes: [] as Array<{ exerciseId: number; takes: number }>,
        linkedSpeakingSubmissionIds:
          component.speakingSubmissions?.map(
            (link: any) => link.speakingSubmissionId,
          ) ?? [],
        linkedWritingSubmissionIds:
          component.writingSubmissions?.map((link: any) => link.submissionId) ??
          [],
        // Writing tasks already submitted in this attempt, so the learner
        // resumes at the first unwritten task instead of task 1.
        writtenQuizIds: [
          ...new Set<number>(
            (component.writingSubmissions ?? [])
              .map((link: any) => link.submission?.quizId)
              .filter((id: unknown): id is number => Number.isInteger(id)),
          ),
        ],
      };
    });
    return {
      id: attempt.id,
      assessmentId: attempt.assessmentId,
      assessment: {
        id: attempt.assessment.id,
        title: attempt.assessment.title,
        productFamily: attempt.assessment.productFamily,
      },
      status: attempt.status,
      startedAt: attempt.startedAt,
      submittedAt: attempt.submittedAt,
      completedAt: attempt.completedAt,
      // Whole-exam clock: S&W 80 minutes, the 4-skill exam 200.
      ...attemptTimeSummary(timed, new Date()),
      components,
      currentComponent:
        components.find(
          (component: any) =>
            component.status !==
            ToeicAssessmentAttemptComponentStatus.COMPLETED,
        ) ?? null,
      nextComponent:
        components.find(
          (component: any) =>
            component.status !==
            ToeicAssessmentAttemptComponentStatus.COMPLETED,
        ) ?? null,
      result: {
        // Per-skill practice results from graded work; no overall score.
        skills: summarizeAssessmentSkills(attempt.components),
        components: components.map((component: any) => ({
          kind: component.kind,
          status: component.status,
          childAttemptId: component.childAttemptId,
          linkedSpeakingSubmissionCount:
            component.linkedSpeakingSubmissionIds.length,
          linkedWritingSubmissionCount:
            component.linkedWritingSubmissionIds.length,
        })),
      },
    };
  }

  private async assertLearnerEntitlements(assessment: any, userId: number) {
    for (const component of assessment.components) {
      if (component.kind !== ToeicAssessmentComponentKind.WRITING) continue;
      const writingSet =
        component.writingSet ??
        (await this.db.toeicWritingSet.findUnique({
          where: { id: component.writingSetId },
          include: { items: { include: { writingQuiz: true } } },
        }));
      for (const item of writingSet?.items ?? [])
        await this.quizAccess.assertAccess(
          item.writingQuiz,
          userId,
          Role.STUDENT,
        );
    }
  }

  /**
   * Links the newest recording of each task. A task with no recording stays
   * unanswered, and a recording still being graded keeps its status in review.
   */
  private async attachSpeakingSubmissions(
    tx: Prisma.TransactionClient,
    attemptComponentId: number,
    practiceSetId: string,
    userId: number,
    startedAt: Date,
    cutoff: Date | null,
  ) {
    const submissions = await tx.speakingSubmission.findMany({
      where: {
        userId,
        submittedAt: { gte: startedAt, ...(cutoff ? { lte: cutoff } : {}) },
        exercise: { practiceSetId },
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, exerciseId: true },
    });
    const newest = new Map<number, number>();
    for (const submission of submissions)
      if (!newest.has(submission.exerciseId))
        newest.set(submission.exerciseId, submission.id);
    await tx.toeicAssessmentSpeakingSubmission.createMany({
      data: [...newest.values()].map((speakingSubmissionId) => ({
        attemptComponentId,
        speakingSubmissionId,
      })),
      skipDuplicates: true,
    });
  }

  /**
   * Stores each written answer ungraded and links the newest submission of
   * each task. Returns the ones still waiting for a grade. The key is fixed
   * per section and task, so a repeated request cannot store an answer twice.
   */
  private async attachWritingAnswers(
    tx: Prisma.TransactionClient,
    attemptComponentId: number,
    writingSetId: number,
    userId: number,
    answers: ToeicWritingAnswerDto[],
    startedAt: Date,
    cutoff: Date | null,
  ) {
    const set = await tx.toeicWritingSet.findUnique({
      where: { id: writingSetId },
      include: {
        items: {
          select: {
            writingQuizId: true,
            writingQuiz: {
              select: {
                questions: {
                  select: { id: true },
                  orderBy: [{ order: 'asc' }, { id: 'asc' }],
                  take: 1,
                },
              },
            },
          },
        },
      },
    });
    const questionOf = new Map(
      (set?.items ?? []).map((item) => [
        item.writingQuizId,
        item.writingQuiz.questions[0]?.id,
      ]),
    );
    for (const { quizId, text } of answers) {
      const answer = text.trim();
      const questionId = questionOf.get(quizId);
      if (!answer || !questionId) continue;
      const clientAttemptId = `assessment-${attemptComponentId}-${quizId}`;
      await tx.submission.upsert({
        where: {
          userId_quizId_clientAttemptId: { userId, quizId, clientAttemptId },
        },
        update: {},
        create: {
          userId,
          quizId,
          clientAttemptId,
          results: { create: [{ questionId, answer }] },
        },
      });
    }
    const submissions = await tx.submission.findMany({
      where: {
        userId,
        submittedAt: { gte: startedAt, ...(cutoff ? { lte: cutoff } : {}) },
        quizId: { in: [...questionOf.keys()] },
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, quizId: true, score: true },
    });
    const newest = new Map<number, (typeof submissions)[number]>();
    for (const submission of submissions)
      if (!newest.has(submission.quizId))
        newest.set(submission.quizId, submission);
    const selected = [...newest.values()];
    await tx.toeicAssessmentWritingSubmission.createMany({
      data: selected.map((submission) => ({
        attemptComponentId,
        submissionId: submission.id,
      })),
      skipDuplicates: true,
    });
    return selected
      .filter((submission) => submission.score === null)
      .map((submission) => submission.id);
  }

  private async completeParentIfReady(
    tx: Prisma.TransactionClient,
    attemptId: number,
    at: Date = new Date(),
  ) {
    const required = await tx.toeicAssessmentAttemptComponent.findMany({
      where: { assessmentAttemptId: attemptId },
      include: { assessmentComponent: true },
    });
    if (
      required.length > 0 &&
      required
        .filter((component) => component.assessmentComponent.required)
        .every(
          (component) =>
            component.status ===
            ToeicAssessmentAttemptComponentStatus.COMPLETED,
        )
    ) {
      await tx.toeicAssessmentAttempt.update({
        where: { id: attemptId },
        data: {
          status: ToeicAssessmentAttemptStatus.COMPLETED,
          submittedAt: at,
          completedAt: at,
        },
      });
    }
  }
}
