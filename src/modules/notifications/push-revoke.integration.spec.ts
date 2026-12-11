import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { dropPushExceptDevice, dropPushOfDevice } from './push-revoke';

/**
 * A signed-out device gets no more push (owner 2026-12-11), against a real
 * schema: the rows saved before the device id existed are NULL, and SQL's
 * `<>` alone would keep them.
 */
describeWithIsolatedDatabase('push revoke PostgreSQL', () => {
  let prisma: PrismaService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];

  /** A learner with a push row on device A, on device B and without a device. */
  const learner = async (tag: string) => {
    const user = await prisma.user.create({
      data: { email: `push_${tag}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    await prisma.pushSubscription.createMany({
      data: ['A', 'B', null].map((deviceId) => ({
        userId: user.id,
        deviceId,
        endpoint: `https://push.invalid/${tag}/${deviceId}/${suffix}`,
        p256dh: 'p',
        auth: 'a',
      })),
    });
    return user.id;
  };
  const devicesOf = async (userId: number) =>
    (await prisma.pushSubscription.findMany({ where: { userId } }))
      .map((s) => s.deviceId ?? 'none')
      .sort();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('signing one device out removes only that device', async () => {
    const mine = await learner('one');
    const other = await learner('one_other');
    await dropPushOfDevice(prisma, mine, 'A');
    expect(await devicesOf(mine)).toEqual(['B', 'none']);
    expect(await devicesOf(other)).toEqual(['A', 'B', 'none']);
  });

  it('signing the other devices out keeps only the current one', async () => {
    const mine = await learner('others');
    await dropPushExceptDevice(prisma, mine, 'B');
    expect(await devicesOf(mine)).toEqual(['B']);
  });

  it('signing every device out removes every row of that account only', async () => {
    const mine = await learner('all');
    const other = await learner('all_other');
    await dropPushExceptDevice(prisma, mine);
    expect(await devicesOf(mine)).toEqual([]);
    expect(await devicesOf(other)).toEqual(['A', 'B', 'none']);
  });
});
