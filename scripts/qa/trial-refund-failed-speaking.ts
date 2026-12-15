/**
 * A Speaking recording that ends FAILED gives back what it was charged
 * (owner 2026-12-15): the daily AI grading (10/30/60) and, on the free PLUS
 * trial, the counted paid-level Speaking grading. Real code against the
 * disposable harness only: the harness clone database and harness Redis
 * (5460 / 6392), account student1 (id looked up by e-mail). The real
 * takeAiGrading and TrialService count, the real SpeakingProcessorService
 * fails a corrupt recording, the real Redis counters are read back.
 *
 * Run: DATABASE_URL=postgresql://harness:harness-disposable@127.0.0.1:5460/<db> \
 *      REDIS_URL=redis://127.0.0.1:6392 MOCK_AZURE_SPEECH=true \
 *      npx ts-node scripts/qa/trial-refund-failed-speaking.ts
 */
import { PrismaClient, SubscriptionSource } from '@prisma/client';
import IORedis from 'ioredis';
import { TrialService } from '../../src/modules/subscription/trial.service';
import { SpeakingProcessorService } from '../../src/modules/speaking/speaking-processor.service';
import { refundGradingsForFailedSubmission } from '../../src/modules/speaking/speaking-ai-quota-refund';
import {
  aiQuotaKey,
  takeAiGrading,
} from '../../src/common/guards/ai-rate-limit.guard';
import { getLearnerDayKey } from '../../src/common/time/business-time.util';
import { check, failureCount } from './harness-api';

const PAID_EXERCISE = 6; // INTERMEDIATE, standalone practice (needs PLUS)
const FREE_EXERCISE = 1; // STARTER (free)

function assertHarness() {
  const url = process.env.DATABASE_URL ?? '';
  const redis = process.env.REDIS_URL ?? '';
  if (!url.includes('@127.0.0.1:5460/') || /kltn_db|kltn_shadow/.test(url))
    throw new Error('DATABASE_URL must be a harness-pg database (5460)');
  if (!redis.includes('127.0.0.1:6392'))
    throw new Error('REDIS_URL must be harness-redis (6392)');
}

async function main() {
  assertHarness();
  const prisma = new PrismaClient();
  const redis = new IORedis(process.env.REDIS_URL as string, {
    maxRetriesPerRequest: null,
  });
  const student = await prisma.user.findUniqueOrThrow({
    where: { email: 'student1@breadtrans.com' },
    select: { id: true },
  });
  const plus = await prisma.planVersion.findFirstOrThrow({
    where: {
      plan: { code: 'PLUS' },
      isCurrent: true,
      status: 'PUBLISHED',
      durationDays: 30,
    },
    select: { id: true },
  });

  const created: number[] = [];
  let trialId = 0;
  let processor: SpeakingProcessorService | undefined;
  const countKey = () => `trial:gradings:${trialId}`;
  const used = async () => Number(await redis.hget(countKey(), 'SPEAKING'));
  const dayKey = getLearnerDayKey();
  const dailyKey = aiQuotaKey(student.id, dayKey);
  const daily = async () => Number(await redis.get(dailyKey));

  try {
    console.log('\n== Trial refund for FAILED Speaking, student1 (harness)');
    await prisma.subscription.deleteMany({
      where: { userId: student.id, source: SubscriptionSource.TRIAL },
    });
    const trial = await prisma.subscription.create({
      data: {
        userId: student.id,
        planVersionId: plus.id,
        status: 'ACTIVE',
        source: SubscriptionSource.TRIAL,
        startsAt: new Date(Date.now() - 3_600_000),
        endsAt: new Date(Date.now() + 3 * 86_400_000),
      },
    });
    trialId = trial.id;
    await redis.del(
      countKey(),
      `trial:refunded:${trialId}`,
      dailyKey,
      `ai_quota_refunded:${student.id}:${dayKey}`,
    );

    const trialService = new TrialService(prisma, redis);
    check(
      'student1 is on the trial (no other paid plan)',
      (await trialService.activeTrial(student.id)) !== null,
    );

    // Three paid-level recordings are counted, as the submit does.
    for (let i = 0; i < 3; i += 1) {
      await trialService.takeGrading(student.id, 'SPEAKING');
      await takeAiGrading(redis, student.id, 'PLUS');
      const row = await prisma.speakingSubmission.create({
        data: {
          userId: student.id,
          exerciseId: PAID_EXERCISE,
          status: 'PENDING',
          audioKey: `qa/trial-refund/${trialId}-${i}.wav`,
          audioMimeType: 'audio/wav',
          provider: 'azure',
        },
      });
      created.push(row.id);
    }
    check(
      'three paid-level gradings counted',
      (await used()) === 3,
      `${await used()}`,
    );

    // A free-level recording (counted by the day, never by the trial).
    await takeAiGrading(redis, student.id, 'PLUS');
    const free = await prisma.speakingSubmission.create({
      data: {
        userId: student.id,
        exerciseId: FREE_EXERCISE,
        status: 'PENDING',
        audioKey: `qa/trial-refund/${trialId}-free.wav`,
        audioMimeType: 'audio/wav',
        provider: 'azure',
      },
    });
    created.push(free.id);
    check(
      'four recordings took four daily AI gradings',
      (await daily()) === 4,
      `${await daily()}`,
    );

    processor = new SpeakingProcessorService(
      prisma,
      {} as never,
      {
        downloadRecordingBuffer: () =>
          Promise.resolve(Buffer.from('not-a-wav-file')),
      } as never,
      { emitAsync: () => Promise.resolve([]) } as never,
    );
    const fail = async (id: number) => {
      await processor!
        .processJob({ submissionId: id, traceId: `qa-${id}` })
        .catch(() => undefined);
    };
    const status = async (id: number) =>
      (await prisma.speakingSubmission.findUniqueOrThrow({ where: { id } }))
        .status;

    // 1. The worker fails a paid-level recording: the grading comes back.
    await fail(created[0]);
    check(
      'paid-level recording is FAILED',
      (await status(created[0])) === 'FAILED',
    );
    check(
      'the trial count drops from 3 to 2',
      (await used()) === 2,
      `${await used()}`,
    );
    check(
      'the daily AI count drops from 4 to 3',
      (await daily()) === 3,
      `${await daily()}`,
    );

    // 2. The same recording again (retry, reconciliation): no second refund.
    await fail(created[0]);
    await refundGradingsForFailedSubmission(prisma as never, redis, created[0]);
    check(
      'the same recording is not refunded twice (trial and daily)',
      (await used()) === 2 && (await daily()) === 3,
      `trial=${await used()} daily=${await daily()}`,
    );

    // 3. A free-level recording that fails gives nothing back.
    await fail(free.id);
    check(
      'free-level recording is FAILED',
      (await status(free.id)) === 'FAILED',
    );
    check(
      'free-level failure leaves the trial count at 2',
      (await used()) === 2,
      `${await used()}`,
    );
    check(
      'free-level failure still gives its daily AI grading back (3 to 2)',
      (await daily()) === 2,
      `${await daily()}`,
    );

    // 3b. An admin is never counted, so nothing is given back for one.
    const admin = await prisma.user.findFirstOrThrow({
      where: { role: 'ADMIN' },
      select: { id: true },
    });
    const adminKey = aiQuotaKey(admin.id, dayKey);
    await redis.set(adminKey, 2, 'EX', 3600);
    const adminRow = await prisma.speakingSubmission.create({
      data: {
        userId: admin.id,
        exerciseId: FREE_EXERCISE,
        status: 'PENDING',
        audioKey: `qa/trial-refund/${trialId}-admin.wav`,
        audioMimeType: 'audio/wav',
        provider: 'azure',
      },
    });
    created.push(adminRow.id);
    await fail(adminRow.id);
    check(
      'an admin recording fails but nothing is given back',
      (await status(adminRow.id)) === 'FAILED' &&
        Number(await redis.get(adminKey)) === 2,
      `${await redis.get(adminKey)}`,
    );
    await redis.del(adminKey, `ai_quota_refunded:${admin.id}:${dayKey}`);

    // 4. What the learner can still do: 5 minus 2 counted = 3 more gradings.
    let granted = 0;
    for (let i = 0; i < 6; i += 1) {
      try {
        await trialService.takeGrading(student.id, 'SPEAKING');
        granted += 1;
      } catch {
        break;
      }
    }
    check(
      'three more paid-level gradings are allowed, then the 6th is refused',
      granted === 3,
      `${granted}`,
    );
    check(
      'the count stops at the limit of 5',
      (await used()) === 5,
      `${await used()}`,
    );
  } finally {
    if (created.length)
      await prisma.speakingSubmission.deleteMany({
        where: { id: { in: created } },
      });
    if (trialId) {
      await redis.del(
        countKey(),
        `trial:refunded:${trialId}`,
        dailyKey,
        `ai_quota_refunded:${student.id}:${dayKey}`,
      );
      await prisma.subscription.deleteMany({ where: { id: trialId } });
    }
    await processor?.close();
    await redis.quit();
    await prisma.$disconnect();
  }

  console.log(`\nfailures=${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
