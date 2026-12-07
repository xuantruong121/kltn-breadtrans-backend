/**
 * Pet hunger on the disposable harness (owner 2026-11-29, finer steps
 * 2026-12-07): satiety falls 8 every 2 hours as 1 point every 15 minutes,
 * happiness 1 every 288 minutes, health 1 every 72 minutes, and every stat
 * keeps its own clock so the part of a step not yet elapsed is never lost. Nothing here touches kltn_db: the pet's
 * stat fields are set with SQL on the harness database only.
 *
 * Usage: HARNESS_DB=<db> npx ts-node --transpile-only scripts/qa/pet-hunger-api.ts
 */
import { call, check, failureCount, newStudent } from './harness-api';
import { harnessExec, harnessQuery } from './harness-db';

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const MIN = 60_000;

/** Sets the stats of every species entry and drops the two newer clocks (data from before 2026-11-29). */
const setPet = (
  u: number,
  s: { satiety: number; health: number; happiness: number; minutesAgo: number },
) =>
  harnessExec(
    `update "UserPet" set roster = (select jsonb_object_agg(k, case when jsonb_typeof(v) = 'object' and v ? 'satiety' then (v - 'happinessUpdatedAt' - 'healthUpdatedAt') || jsonb_build_object('satiety', ${s.satiety}, 'health', ${s.health}, 'happiness', ${s.happiness}, 'stateUpdatedAt', to_char((now() - interval '${s.minutesAgo} minutes') at time zone 'utc', ${ISO})) else v end) from jsonb_each(roster::jsonb) as e(k, v)) where "userId" = ${u}`,
  );

const clocks = (u: number) => {
  const rows = harnessQuery(
    `select e.value->>'stateUpdatedAt', e.value->>'happinessUpdatedAt', e.value->>'healthUpdatedAt' from "UserPet", jsonb_each(roster::jsonb) e where "userId" = ${u} and jsonb_typeof(e.value) = 'object' and e.value ? 'satiety' order by (e.value ? 'happinessUpdatedAt') desc limit 1`,
  );
  const [state, happiness, health] = rows[0] ?? [];
  const ms = (v?: string) => (v && v !== '' ? new Date(v).getTime() : NaN);
  return {
    state: ms(state),
    happiness: ms(happiness),
    health: ms(health),
    healthRaw: health,
  };
};

const near = (a: number, b: number, tolMin = 2) =>
  Math.abs(a - b) <= tolMin * MIN;

async function main() {
  const { token, userId } = await newStudent('pet-hunger');
  const get = async () => (await call('GET', '/gamification/pet', token)).data;
  await get(); // creates the pet
  const fund = (amount: number) =>
    harnessExec(
      `insert into "UserStats" ("userId","totalBanhRan") values (${userId}, ${amount}) on conflict ("userId") do update set "totalBanhRan" = ${amount}`,
    );
  fund(500);

  // 1. Full pet, 6 hours later: 24 steps of 15 minutes = 76, and feeding opens at < 80.
  setPet(userId, {
    satiety: 100,
    health: 100,
    happiness: 100,
    minutesAgo: 360,
  });
  let p = await get();
  check(
    '6 hours after full: satiety 76',
    p.satiety === 76,
    `satiety=${p.satiety}`,
  );
  check(
    '76 is NORMAL and can be fed',
    p.satietyState === 'NORMAL' && p.canFeed === true,
    `${p.satietyState} canFeed=${p.canFeed}`,
  );

  // 2. Just under a step: 5 h 10 min = 20 steps (80, still FULL) and the clock sits 10 minutes back, not at now.
  setPet(userId, {
    satiety: 100,
    health: 100,
    happiness: 100,
    minutesAgo: 310,
  });
  p = await get();
  check(
    '5 h 10 min after full: satiety 80, still FULL and not feedable',
    p.satiety === 80 && p.satietyState === 'FULL' && p.canFeed === false,
    `satiety=${p.satiety} ${p.satietyState}`,
  );
  check(
    'the satiety clock moved 5 hours, not to now (10 minutes left over)',
    near(new Date(p.stateUpdatedAt).getTime(), Date.now() - 10 * MIN),
    `stateUpdatedAt=${p.stateUpdatedAt}`,
  );
  const first = clocks(userId);
  p = await get();
  const second = clocks(userId);
  check(
    'opening again right away changes nothing',
    p.satiety === 80 && second.state === first.state,
    `satiety=${p.satiety}`,
  );

  // 3. The leftover is kept: 3 hours before, open (12 steps), then 3 hours later (24 steps in all).
  setPet(userId, {
    satiety: 100,
    health: 100,
    happiness: 100,
    minutesAgo: 180,
  });
  p = await get();
  check(
    '3 hours: 12 steps, satiety 88',
    p.satiety === 88,
    `satiety=${p.satiety}`,
  );
  harnessExec(
    `update "UserPet" set roster = (select jsonb_object_agg(k, case when jsonb_typeof(v) = 'object' and v ? 'satiety' then v || jsonb_build_object('stateUpdatedAt', to_char(((v->>'stateUpdatedAt')::timestamptz - interval '3 hours') at time zone 'utc', ${ISO}), 'happinessUpdatedAt', to_char(((v->>'happinessUpdatedAt')::timestamptz - interval '3 hours') at time zone 'utc', ${ISO})) else v end) from jsonb_each(roster::jsonb) as e(k, v)) where "userId" = ${userId}`,
  );
  p = await get();
  check(
    '3 more hours (6 in all): satiety 76, as if opened once',
    p.satiety === 76,
    `satiety=${p.satiety}`,
  );

  // 4. Starvation: 20 h 15 min from full is the line (satiety 19), health falls from there, 1 every 72 minutes.
  setPet(userId, {
    satiety: 100,
    health: 100,
    happiness: 100,
    minutesAgo: 1440,
  });
  p = await get();
  check(
    '24 hours: satiety 4, health 97 (3 h 45 min starving = 3 steps)',
    p.satiety === 4 && p.health === 97,
    `satiety=${p.satiety} health=${p.health}`,
  );
  check(
    '24 hours: happiness lost one day, 95',
    p.happiness === 95,
    `happiness=${p.happiness}`,
  );
  let c = clocks(userId);
  check(
    'health clock = line (20 h 15 min in) plus 3 whole steps, 9 minutes back',
    near(c.health, Date.now() - 9 * MIN),
    `healthUpdatedAt=${new Date(c.health).toISOString()}`,
  );

  setPet(userId, {
    satiety: 100,
    health: 100,
    happiness: 100,
    minutesAgo: 1800,
  });
  p = await get();
  check(
    '30 hours: satiety 0, health 92 (585 min starving = 8 steps)',
    p.satiety === 0 && p.health === 92,
    `satiety=${p.satiety} health=${p.health}`,
  );

  // 5. A starving pet opened every 3 hours still loses health every 72 minutes.
  setPet(userId, { satiety: 10, health: 100, happiness: 100, minutesAgo: 720 });
  harnessExec(
    `update "UserPet" set roster = (select jsonb_object_agg(k, case when jsonb_typeof(v) = 'object' and v ? 'satiety' then v || jsonb_build_object('healthUpdatedAt', v->>'stateUpdatedAt') else v end) from jsonb_each(roster::jsonb) as e(k, v)) where "userId" = ${userId}`,
  );
  p = await get();
  check(
    'starving 12 hours: health 90, satiety 0',
    p.health === 90 && p.satiety === 0,
    `health=${p.health} satiety=${p.satiety}`,
  );

  // 6. Feeding: +35 satiety, and the health clock stops.
  setPet(userId, { satiety: 40, health: 80, happiness: 70, minutesAgo: 10 });
  const fed = await call('POST', '/gamification/pet/feed', token);
  check('feed answers 2xx', fed.status < 300, `status=${fed.status}`);
  p = await get();
  check(
    'fed from 40 ten minutes ago: satiety 75, health 90',
    p.satiety === 75 && p.health === 90,
    `satiety=${p.satiety} health=${p.health}`,
  );
  c = clocks(userId);
  check(
    'feeding clears the health clock',
    c.healthRaw === '' || c.healthRaw === undefined || Number.isNaN(c.health),
    `healthUpdatedAt=${c.healthRaw}`,
  );
  check(
    'feeding puts the satiety clock at now',
    near(c.state, Date.now()),
    `stateUpdatedAt=${new Date(c.state).toISOString()}`,
  );

  // 7. Data from before the new clocks decays correctly and gets the clocks.
  setPet(userId, { satiety: 10, health: 90, happiness: 95, minutesAgo: 1560 });
  p = await get();
  check(
    'old-format pet, 26 hours: satiety 0, health 69, happiness 90',
    p.satiety === 0 && p.health === 69 && p.happiness === 90,
    `satiety=${p.satiety} health=${p.health} happiness=${p.happiness}`,
  );
  c = clocks(userId);
  check(
    'the two new clocks were written',
    !Number.isNaN(c.happiness) && !Number.isNaN(c.health),
    `happiness=${c.happiness} health=${c.health}`,
  );

  console.log(failureCount() === 0 ? '\nALL PASS' : `\n${failureCount()} FAIL`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
