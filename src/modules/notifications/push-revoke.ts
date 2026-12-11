import { Logger } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * A device that was signed out gets no more push (owner 2026-12-11): logout,
 * remote sign-out, a new password. A session that only ran out keeps its
 * subscription, so study reminders still arrive; so does an account waiting
 * for deletion (owner 2026-11-21).
 */
const logger = new Logger('PushRevoke');

type Db = Pick<PrismaClient, 'pushSubscription'>;

async function drop(db: Db, where: Prisma.PushSubscriptionWhereInput) {
  try {
    await db.pushSubscription.deleteMany({ where });
  } catch (error) {
    // Never fails the sign-out or the password change it follows.
    logger.warn(`push_revoke_failed: ${String(error).slice(0, 160)}`);
  }
}

export const dropPushOfDevice = (db: Db, userId: number, deviceId: string) =>
  drop(db, { userId, deviceId });

/**
 * Every device but `keep`; without `keep`, every device. Rows saved before the
 * device id existed go too: SQL's `<>` alone would keep them.
 */
export const dropPushExceptDevice = (db: Db, userId: number, keep?: string) =>
  drop(db, {
    userId,
    ...(keep ? { OR: [{ deviceId: null }, { deviceId: { not: keep } }] } : {}),
  });
