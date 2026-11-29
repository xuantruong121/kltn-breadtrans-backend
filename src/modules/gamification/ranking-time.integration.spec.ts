import { Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { getBusinessDayKey } from '../../common/time/business-time.util';
import { RankingService } from './ranking.service';

/**
 * The study-time board against a real database (owner 2026-11-29): learners
 * ranked by the seconds in `StudyTime`, a period starting on its first
 * learner day, students only.
 */
describeWithIsolatedDatabase('RankingService time board', () => {
  let prisma: PrismaService;
  let service: RankingService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  const dayKeyAgo = (days: number) =>
    getBusinessDayKey(new Date(Date.now() - days * 86_400_000));

  const learner = async (tag: string, role: Role = Role.STUDENT) => {
    const user = await prisma.user.create({
      data: { email: `rank_time_${tag}_${suffix}@breadtrans.local`, role },
    });
    userIds.push(user.id);
    return user.id;
  };
  const study = (userId: number, dayKey: string, seconds: number) =>
    prisma.studyTime.create({
      data: { userId, dayKey, skill: 'LISTENING', seconds },
    });
  const mine = (entries: { userId: number; value: number }[], ids: number[]) =>
    entries.filter((e) => ids.includes(e.userId));

  let a: number;
  let b: number;
  let c: number;
  let admin: number;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new RankingService(prisma);
    a = await learner('a');
    b = await learner('b');
    c = await learner('c');
    admin = await learner('admin', Role.ADMIN);
    // a: 3,600 s today and 1,800 s yesterday; b: 600 s today;
    // c: 7,200 s forty days ago; the admin studied too and never appears.
    await study(a, dayKeyAgo(0), 3600);
    await study(a, dayKeyAgo(1), 1800);
    await study(b, dayKeyAgo(0), 600);
    await study(c, dayKeyAgo(40), 7200);
    await study(admin, dayKeyAgo(0), 99_999);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('today counts only today, best first', async () => {
    const out = await service.getRanking('time', 'today', b);
    const ours = mine(out.entries, [a, b, c, admin]);
    expect(ours.map((e) => [e.userId, e.value])).toEqual([
      [a, 3600],
      [b, 600],
    ]);
    expect(out.me).toMatchObject({ value: 600 });
  });

  it('all time adds every day, so the old session counts', async () => {
    const out = await service.getRanking('time', 'all', c);
    const ours = mine(out.entries, [a, b, c, admin]);
    expect(ours.map((e) => [e.userId, e.value])).toEqual([
      [c, 7200],
      [a, 5400],
      [b, 600],
    ]);
  });

  it('the month leaves out a session from forty days ago', async () => {
    const out = await service.getRanking('time', 'month', c);
    expect(mine(out.entries, [c])).toHaveLength(0);
    expect(out.me).toMatchObject({ rank: null, value: 0 });
  });

  it('an admin never appears, however long they studied', async () => {
    const out = await service.getRanking('time', 'today');
    expect(mine(out.entries, [admin])).toHaveLength(0);
  });
});
