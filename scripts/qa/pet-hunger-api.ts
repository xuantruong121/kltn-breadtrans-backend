/**
 * Pet hunger on the disposable harness (owner 2026-11-29): satiety falls 8
 * every 2 hours (was 4), and every stat keeps its own clock so the part of a
 * step not yet elapsed is never lost. Nothing here touches kltn_db: the pet's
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
  s: { satiety: number; health: number; happiness: number; hoursAgo: number },
) =>
  harnessExec(
    `update "UserPet" set roster = (select jsonb_object_agg(k, case when jsonb_typeof(v) = 'object' and v ? 'satiety' then (v - 'happinessUpdatedAt' - 'healthUpdatedAt') || jsonb_build_object('satiety', ${s.satiety}, 'health', ${s.health}, 'happiness', ${s.happiness}, 'stateUpdatedAt', to_char((now() - interval '${s.hoursAgo} hours') at time zone 'utc', ${ISO})) else v end) from jsonb_each(roster::jsonb) as e(k, v)) where "userId" = ${u}`,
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

  // 1. Full pet, 6 hours later: 3 steps of 2 hours = 76, and feeding opens at < 80.
  setPet(userId, { satiety: 100, health: 100, happiness: 100, hoursAgo: 6 });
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

  // 2. Just under the step: 5 hours = 2 steps (84, still FULL) and the clock sits 1 hour back, not at now.
  setPet(userId, { satiety: 100, health: 100, happiness: 100, hoursAgo: 5 });
  p = await get();
  check(
    '5 hours after full: satiety 84, still FULL and not feedable',
    p.satiety === 84 && p.satietyState === 'FULL' && p.canFeed === false,
    `satiety=${p.satiety} ${p.satietyState}`,
  );
  check(
    'the satiety clock moved 4 hours, not to now (1 hour left over)',
    near(new Date(p.stateUpdatedAt).getTime(), Date.now() - 1 * 60 * MIN),
    `stateUpdatedAt=${p.stateUpdatedAt}`,
  );
  const first = clocks(userId);
  p = await get();
  const second = clocks(userId);
  check(
    'opening again right away changes nothing',
    p.satiety === 84 && second.state === first.state,
    `satiety=${p.satiety}`,
  );

  // 3. The leftover is kept: 3 hours before, open (1 step), then 3 hours later (2 more steps in total of 6 hours).
  setPet(userId, { satiety: 100, health: 100, happiness: 100, hoursAgo: 3 });
  p = await get();
  check(
    '3 hours: one step, satiety 92',
    p.satiety === 92,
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

  // 4. Starvation: 22 hours from full is the line, health falls from there, 5 every 6 hours.
  setPet(userId, { satiety: 100, health: 100, happiness: 100, hoursAgo: 24 });
  p = await get();
  check(
    '24 hours: satiety 4, health still 100 (only 2 hours starving)',
    p.satiety === 4 && p.health === 100,
    `satiety=${p.satiety} health=${p.health}`,
  );
  check(
    '24 hours: happiness lost one day, 95',
    p.happiness === 95,
    `happiness=${p.happiness}`,
  );
  let c = clocks(userId);
  check(
    'health clock starts when satiety went under 20 (22 hours in)',
    near(c.health, Date.now() - 2 * 60 * MIN),
    `healthUpdatedAt=${new Date(c.health).toISOString()}`,
  );

  setPet(userId, { satiety: 100, health: 100, happiness: 100, hoursAgo: 30 });
  p = await get();
  check(
    '30 hours: satiety 0, health 95 (one 6-hour step of starving)',
    p.satiety === 0 && p.health === 95,
    `satiety=${p.satiety} health=${p.health}`,
  );

  // 5. A starving pet opened every 3 hours still loses health every 6 hours.
  setPet(userId, { satiety: 10, health: 100, happiness: 100, hoursAgo: 12 });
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
  setPet(userId, { satiety: 40, health: 80, happiness: 70, hoursAgo: 1 });
  const fed = await call('POST', '/gamification/pet/feed', token);
  check('feed answers 2xx', fed.status < 300, `status=${fed.status}`);
  p = await get();
  check(
    'fed from 40 an hour ago: satiety 75, health 90',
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
  setPet(userId, { satiety: 10, health: 90, happiness: 95, hoursAgo: 26 });
  p = await get();
  check(
    'old-format pet, 26 hours: satiety 0, health 70, happiness 90',
    p.satiety === 0 && p.health === 70 && p.happiness === 90,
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
