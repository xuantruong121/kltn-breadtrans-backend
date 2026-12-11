import { dropPushExceptDevice, dropPushOfDevice } from './push-revoke';

describe('push revoke', () => {
  it('a failed cleanup does not fail the sign-out or the password change', async () => {
    const prisma = {
      pushSubscription: {
        deleteMany: jest.fn().mockRejectedValue(new Error('db down')),
      },
    };
    await expect(
      dropPushOfDevice(prisma as never, 5, 'A'),
    ).resolves.toBeUndefined();
    await expect(
      dropPushExceptDevice(prisma as never, 5),
    ).resolves.toBeUndefined();
  });
});
