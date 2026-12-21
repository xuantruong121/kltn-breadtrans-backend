import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { GamificationService } from '../gamification/gamification.service';
import { CASES, getCase } from './cases';
import {
  REWARD_BY_STARS,
  StoryRuleError,
  type StoryState,
  accuse,
  answer,
  currentQuestion,
  endingFor,
  errorsOf,
  hint,
  newState,
  parseState,
  publicView,
  starsFor,
} from './story.logic';
import type { StoryCase, StoryClue, StoryLine, SuspectId } from './story.types';

export const STORY_REWARD_SOURCE = 'STORY_CASE';

const VERDICT_MESSAGE = {
  culprit: 'Người này không phải thủ phạm. Xem lại các manh mối nhé.',
  proof:
    'Đúng người, nhưng hai manh mối này chưa chứng minh được. Thử cặp khác.',
  unknown_clue: 'Bạn chưa tìm thấy manh mối đó.',
  ok: 'Chính xác! Còn một câu cuối để khép lại vụ án.',
} as const;

type Tx = Prisma.TransactionClient;

const lineOut = (l: StoryLine | null) =>
  l ? { id: l.id, speaker: l.speaker, text: l.text, textVi: l.textVi } : null;
const clueOut = (c: StoryClue) => ({
  id: c.id,
  text: c.text,
  textVi: c.textVi,
});

/**
 * Thám Tử Bánh Mì. The case is code; the learner's place in it is one row of
 * StoryProgress. Every move takes an advisory lock for (learner, case), so two
 * requests that arrive together cannot both read the same state, and the
 * reward for the first solve is paid in the same transaction that records it.
 */
@Injectable()
export class StoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gamification: GamificationService,
  ) {}

  private caseOrThrow(caseId: string): StoryCase {
    const c = getCase(caseId);
    if (!c) throw new NotFoundException('Không có vụ án này.');
    return c;
  }

  /** Runs `fn` on the learner's row for the case with the lock held. */
  private async locked<T>(
    userId: number,
    caseId: string,
    fn: (
      tx: Tx,
      row: { status: string; stars: number | null; state: StoryState } | null,
    ) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`story:${userId}:${caseId}`}))`;
      const row = await tx.storyProgress.findUnique({
        where: { userId_caseId: { userId, caseId } },
      });
      const state = row ? parseState(row.state) : null;
      return fn(
        tx,
        row && state ? { status: row.status, stars: row.stars, state } : null,
      );
    });
  }

  private snapshot(
    c: StoryCase,
    userId: number,
    state: StoryState,
    status: string,
    bestStars: number | null,
  ) {
    const view = publicView(c, state, `${userId}:${c.id}`);
    return {
      status,
      bestStars,
      introVi: c.introVi,
      view,
      result: state.phase === 'solved' ? this.result(c, state) : null,
    };
  }

  private result(c: StoryCase, state: StoryState) {
    const ending = endingFor(c, state);
    return {
      stars: ending.stars,
      ending: {
        text: ending.text,
        textVi: ending.textVi,
        epilogue: ending.epilogue,
      },
      words: c.words,
      mistakes: state.mistakes,
      hintsUsed: state.hints,
      accuseMisses: state.accuseMisses,
      errors: errorsOf(state),
    };
  }

  async list(userId: number) {
    const rows = await this.prisma.storyProgress.findMany({
      where: { userId },
      select: { caseId: true, status: true, stars: true, state: true },
    });
    const byCase = new Map(rows.map((r) => [r.caseId, r]));
    return {
      cases: CASES.map((c) => {
        const row = byCase.get(c.id);
        const state = row ? parseState(row.state) : null;
        return {
          id: c.id,
          title: c.title,
          titleVi: c.titleVi,
          level: c.level,
          blurbVi: c.blurbVi,
          steps: c.steps.length,
          status: row?.status ?? 'NEW',
          bestStars: row?.stars ?? null,
          /** A solved case being played again. */
          replaying:
            !!state && row?.status === 'SOLVED' && state.phase !== 'solved',
          rewards: REWARD_BY_STARS,
        };
      }),
    };
  }

  /** Opens the case (starting it the first time) and returns where the learner is. */
  async start(userId: number, caseId: string) {
    const c = this.caseOrThrow(caseId);
    return this.locked(userId, caseId, async (tx, row) => {
      if (row) {
        return this.snapshot(c, userId, row.state, row.status, row.stars);
      }
      const state = newState();
      await tx.storyProgress.upsert({
        where: { userId_caseId: { userId, caseId } },
        create: {
          userId,
          caseId,
          state: state as unknown as Prisma.InputJsonValue,
        },
        update: { state: state as unknown as Prisma.InputJsonValue },
      });
      return this.snapshot(c, userId, state, 'IN_PROGRESS', null);
    });
  }

  async current(userId: number, caseId: string) {
    const c = this.caseOrThrow(caseId);
    const row = await this.prisma.storyProgress.findUnique({
      where: { userId_caseId: { userId, caseId } },
    });
    const state = row ? parseState(row.state) : null;
    if (!row || !state) return null;
    return this.snapshot(c, userId, state, row.status, row.stars);
  }

  /** Plays a solved case again, for more stars. The reward is paid only once. */
  async restart(userId: number, caseId: string) {
    const c = this.caseOrThrow(caseId);
    return this.locked(userId, caseId, async (tx, row) => {
      if (!row) throw new NotFoundException('Bạn chưa bắt đầu vụ án này.');
      if (row.state.phase !== 'solved') {
        throw new BadRequestException(
          'Chỉ chơi lại được khi đã phá xong vụ án.',
        );
      }
      const state = newState();
      await tx.storyProgress.update({
        where: { userId_caseId: { userId, caseId } },
        data: { state: state as unknown as Prisma.InputJsonValue },
      });
      return this.snapshot(c, userId, state, row.status, row.stars);
    });
  }

  private static rule<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof StoryRuleError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  async answer(
    userId: number,
    caseId: string,
    dto: { questionId: string; optionId: string },
  ) {
    const c = this.caseOrThrow(caseId);
    return this.locked(userId, caseId, async (tx, row) => {
      if (!row) throw new NotFoundException('Bạn chưa bắt đầu vụ án này.');
      const q = currentQuestion(c, row.state);
      if (!q || q.id !== dto.questionId) {
        throw new ConflictException('Câu hỏi đã đổi, hãy tải lại.');
      }
      const r = StoryService.rule(() => answer(c, row.state, dto.optionId));
      const solvedNow = r.state.phase === 'solved';

      let reward: { granted: number; firstClear: boolean } | null = null;
      let bestStars = row.stars;
      let status = row.status;
      let stars = row.stars;
      if (solvedNow) {
        const earned = starsFor(r.state);
        bestStars = Math.max(row.stars ?? 0, earned);
        stars = bestStars;
        const firstClear = row.status !== 'SOLVED';
        status = 'SOLVED';
        let granted = 0;
        if (firstClear) {
          // One reward per case: the reference is the case, so a repeat pays nothing.
          const paid = await this.gamification.awardBanh(
            userId,
            REWARD_BY_STARS[earned],
            STORY_REWARD_SOURCE,
            caseId,
            { isCapped: false, metadata: { stars: earned } },
            tx,
          );
          granted = paid.granted;
        }
        reward = { granted, firstClear };
      }

      await tx.storyProgress.update({
        where: { userId_caseId: { userId, caseId } },
        data: {
          state: r.state as unknown as Prisma.InputJsonValue,
          status,
          stars,
          ...(solvedNow ? { solvedAt: new Date() } : {}),
        },
      });

      return {
        correct: r.correct,
        reply: lineOut(r.reply),
        bonusLine: lineOut(r.bonusLine),
        newClues: r.clueIds
          .map((id) => c.clues.find((x) => x.id === id))
          .filter((x): x is StoryClue => !!x)
          .map(clueOut),
        stepDone: r.stepDone,
        reward,
        ...this.snapshot(c, userId, r.state, status, bestStars),
      };
    });
  }

  async hint(userId: number, caseId: string, dto: { questionId: string }) {
    const c = this.caseOrThrow(caseId);
    return this.locked(userId, caseId, async (tx, row) => {
      if (!row) throw new NotFoundException('Bạn chưa bắt đầu vụ án này.');
      const q = currentQuestion(c, row.state);
      if (!q || q.id !== dto.questionId) {
        throw new ConflictException('Câu hỏi đã đổi, hãy tải lại.');
      }
      const r = StoryService.rule(() => hint(c, row.state));
      if (r.state !== row.state) {
        await tx.storyProgress.update({
          where: { userId_caseId: { userId, caseId } },
          data: { state: r.state as unknown as Prisma.InputJsonValue },
        });
      }
      return {
        promptVi: r.promptVi,
        linesVi: r.linesVi,
        struckOptionId: r.struckOptionId,
        ...this.snapshot(c, userId, r.state, row.status, row.stars),
      };
    });
  }

  async accuse(
    userId: number,
    caseId: string,
    dto: { suspectId: SuspectId; clueIds: string[] },
  ) {
    const c = this.caseOrThrow(caseId);
    return this.locked(userId, caseId, async (tx, row) => {
      if (!row) throw new NotFoundException('Bạn chưa bắt đầu vụ án này.');
      const r = StoryService.rule(() =>
        accuse(c, row.state, dto.suspectId, dto.clueIds),
      );
      if (r.state !== row.state) {
        await tx.storyProgress.update({
          where: { userId_caseId: { userId, caseId } },
          data: { state: r.state as unknown as Prisma.InputJsonValue },
        });
      }
      return {
        verdict: r.verdict,
        message: VERDICT_MESSAGE[r.verdict],
        ...this.snapshot(c, userId, r.state, row.status, row.stars),
      };
    });
  }
}
