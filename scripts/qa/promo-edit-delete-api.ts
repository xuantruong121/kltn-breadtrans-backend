/**
 * Promo codes: edit and delete over HTTP, on the disposable harness only
 * (qa-backend on :3101, database promo_edit_qa, a clone of kltn_db).
 *
 * Creates its own codes (QAEDIT-*) and a learner who buys with one, checks the
 * edit/delete rules end to end, and removes what it made. The three real
 * codes in the clone are only read.
 *
 * Usage: HARNESS_DB=promo_edit_qa npx ts-node --transpile-only scripts/qa/promo-edit-delete-api.ts
 */
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';
import { harnessExec, harnessQuery } from './harness-db';

const PREFIX = `QAEDIT-${Date.now().toString(36).toUpperCase()}`;

async function main() {
  const admin = await newAdmin('promo-edit');
  const t = admin.token;
  const make = async (suffix: string, body: Record<string, unknown> = {}) => {
    const res = await call('POST', '/admin/promo-codes', t, {
      code: `${PREFIX}-${suffix}`,
      percentOff: 20,
      ...body,
    });
    return res;
  };
  const list = async () =>
    (await call('GET', '/admin/promo-codes?source=ADMIN&limit=100', t)).data
      .data as Array<Record<string, any>>;
  const byCode = async (code: string) =>
    (await list()).find((row) => row.code === code);

  // Real codes: only read.
  const before = await list();
  check(
    'list carries purchaseCount and openPurchaseCount on every row',
    before.length > 0 &&
      before.every(
        (r) =>
          typeof r.purchaseCount === 'number' &&
          typeof r.openPurchaseCount === 'number',
      ),
  );

  // 1. unused code: every field edits, then deletes.
  const unused = await make('A', { maxRedemptions: 5, note: 'goc' });
  check('create works', unused.status === 201, String(unused.status));
  const id = unused.data.id as number;
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const edited = await call('PATCH', `/admin/promo-codes/${id}`, t, {
    percentOff: 35,
    planCodes: ['PLUS'],
    validTo: future,
    maxRedemptions: 9,
    note: 'moi',
  });
  check(
    'unused code: all five fields change in one PATCH',
    edited.status === 200 &&
      edited.data.percentOff === 35 &&
      edited.data.planCodes.join() === 'PLUS' &&
      edited.data.maxRedemptions === 9 &&
      edited.data.note === 'moi' &&
      !!edited.data.validTo,
    JSON.stringify(edited.data).slice(0, 200),
  );
  const cleared = await call('PATCH', `/admin/promo-codes/${id}`, t, {
    validTo: null,
    maxRedemptions: null,
    note: '',
  });
  check(
    'null clears the expiry and the limit; empty note clears the note',
    cleared.status === 200 &&
      cleared.data.validTo === null &&
      cleared.data.maxRedemptions === null &&
      cleared.data.note === null,
  );
  const past = await call('PATCH', `/admin/promo-codes/${id}`, t, {
    validTo: new Date(Date.now() - 86_400_000).toISOString(),
  });
  check(
    'an expiry in the past is 400',
    past.status === 400,
    String(past.status),
  );
  const typed = await call('PATCH', `/admin/promo-codes/${id}`, t, {
    code: 'HACKED',
    note: 'x',
  });
  check(
    'the code text never changes (code is dropped from the body)',
    typed.status === 200 && typed.data.code === `${PREFIX}-A`,
    typed.data?.code,
  );
  const old = await call('PATCH', `/admin/promo-codes/${id}`, t, {
    active: false,
  });
  check(
    'the old { active } body still works',
    old.status === 200 && old.data.active === false,
  );
  const gone = await call('DELETE', `/admin/promo-codes/${id}`, t);
  check(
    'delete of an unused code is 200',
    gone.status === 200,
    String(gone.status),
  );
  check('...and the row is gone', (await byCode(`${PREFIX}-A`)) === undefined);
  check(
    'delete of a missing code is 404',
    (await call('DELETE', `/admin/promo-codes/${id}`, t)).status === 404,
  );
  check(
    'edit of a missing code is 404',
    (await call('PATCH', `/admin/promo-codes/${id}`, t, { note: 'x' }))
      .status === 404,
  );

  // 2. a code with an open payment.
  const used = await make('B', { maxRedemptions: 10 });
  const usedId = used.data.id as number;
  const plan = harnessQuery(
    `select pv.id from "PlanVersion" pv join "Plan" p on p.id = pv."planId" where p.code = 'PLUS' and pv."isCurrent" order by pv.id desc limit 1`,
  );
  const versionId = Number(plan[0]?.[0]);
  check('harness has a current PLUS version', Number.isInteger(versionId));
  const buyers = [
    await newStudent('promo-buy-1'),
    await newStudent('promo-buy-2'),
  ];
  for (const [i, buyer] of buyers.entries()) {
    const login = await call('POST', '/auth/login', undefined, {
      email: buyer.email,
      password: buyer.password,
    });
    const token = login.data.accessToken ?? login.data.access_token;
    const bought = await call('POST', '/plan-purchases', token, {
      planVersionId: versionId,
      promoCode: `${PREFIX}-B`,
      idempotencyKey: `qaedit-${PREFIX}-${i}-${Date.now()}`,
    });
    check(
      `learner ${i + 1} opens a purchase with the code`,
      bought.status === 201 || bought.status === 200,
      `${bought.status} ${JSON.stringify(bought.message ?? bought.data).slice(0, 120)}`,
    );
  }
  const row = await byCode(`${PREFIX}-B`);
  check(
    'list shows purchaseCount 2 and openPurchaseCount 2',
    row?.purchaseCount === 2 && row?.openPurchaseCount === 2,
    JSON.stringify([row?.purchaseCount, row?.openPurchaseCount]),
  );
  const del = await call('DELETE', `/admin/promo-codes/${usedId}`, t);
  check(
    'delete of a code on a purchase is 409',
    del.status === 409,
    String(del.status),
  );
  check(
    '...and says why',
    /lượt mua|tắt mã/i.test(String(del.message)),
    String(del.message),
  );
  check(
    '...and the row is still there',
    (await byCode(`${PREFIX}-B`)) !== undefined,
  );
  for (const [name, body] of [
    ['percentOff', { percentOff: 50 }],
    ['planCodes', { planCodes: ['PRO'] }],
  ] as const) {
    const res = await call('PATCH', `/admin/promo-codes/${usedId}`, t, body);
    check(
      `used code: ${name} is locked (409)`,
      res.status === 409,
      String(res.status),
    );
  }
  const low = await call('PATCH', `/admin/promo-codes/${usedId}`, t, {
    maxRedemptions: 1,
  });
  check(
    'limit below 2 open payments is 409 and names the minimum',
    low.status === 409 && /2/.test(String(low.message)),
    String(low.message),
  );
  const atTwo = await call('PATCH', `/admin/promo-codes/${usedId}`, t, {
    maxRedemptions: 2,
  });
  check('limit equal to the open payments is allowed', atTwo.status === 200);
  const extend = await call('PATCH', `/admin/promo-codes/${usedId}`, t, {
    validTo: future,
    note: 'gia han',
  });
  check(
    'used code: expiry and description still edit',
    extend.status === 200 && extend.data.note === 'gia han',
  );
  const percentSame = await call('PATCH', `/admin/promo-codes/${usedId}`, t, {
    percentOff: 20,
  });
  check(
    'used code: the same percent is not a change (200)',
    percentSame.status === 200,
  );

  // 3. win-back code.
  const winback = harnessQuery(
    `select id from "PromoCode" where source = 'WINBACK' limit 1`,
  );
  let winbackId = Number(winback[0]?.[0]);
  let madeWinback = false;
  if (!Number.isInteger(winbackId)) {
    const owner = buyers[0];
    const userId = Number(
      harnessQuery(
        `select id from "User" where email = '${owner.email}'`,
      )[0][0],
    );
    winbackId = Number(
      harnessExec(
        `insert into "PromoCode" (code, "percentOff", "planCodes", "perUserOnce", source, "userId", active, "updatedAt") values ('QUAYLAI-QAEDIT', 20, '{}', true, 'WINBACK', ${userId}, true, now()) returning id`,
      )[0][0],
    );
    madeWinback = true;
  }
  check(
    'win-back: delete is 409',
    (await call('DELETE', `/admin/promo-codes/${winbackId}`, t)).status === 409,
  );
  check(
    'win-back: percentOff edit is 409',
    (
      await call('PATCH', `/admin/promo-codes/${winbackId}`, t, {
        percentOff: 30,
      })
    ).status === 409,
  );
  check(
    'win-back: note edit is 409',
    (await call('PATCH', `/admin/promo-codes/${winbackId}`, t, { note: 'x' }))
      .status === 409,
  );
  const wbToggle = await call('PATCH', `/admin/promo-codes/${winbackId}`, t, {
    active: false,
  });
  check('win-back: switch off still works', wbToggle.status === 200);
  await call('PATCH', `/admin/promo-codes/${winbackId}`, t, { active: true });

  // 4. rules for the caller.
  const student = await newStudent('promo-nonadmin');
  const sLogin = await call('POST', '/auth/login', undefined, {
    email: student.email,
    password: student.password,
  });
  const sToken = sLogin.data.accessToken ?? sLogin.data.access_token;
  check(
    'a learner cannot delete (403)',
    (await call('DELETE', `/admin/promo-codes/${usedId}`, sToken)).status ===
      403,
  );
  check(
    'a learner cannot edit (403)',
    (await call('PATCH', `/admin/promo-codes/${usedId}`, sToken, { note: 'x' }))
      .status === 403,
  );

  // The three real codes were never touched.
  const after = await list();
  const real = ['WELCOME2026', 'GIAHAN20', 'TET2027'];
  check(
    'the real codes are unchanged',
    real.every((code) => {
      const a = before.find((r) => r.code === code);
      const b = after.find((r) => r.code === code);
      return (
        a &&
        b &&
        a.percentOff === b.percentOff &&
        a.active === b.active &&
        a.note === b.note &&
        a.maxRedemptions === b.maxRedemptions
      );
    }),
  );

  // Clean up what this run made, in the clone.
  const ofCode = `select id from "PlanPurchase" where "promoCodeId" = ${usedId}`;
  harnessExec(
    `delete from "PayOSPaymentIntent" where "planPaymentId" in (select id from "PlanPayment" where "planPurchaseId" in (${ofCode}))`,
  );
  harnessExec(
    `delete from "PlanPayment" where "planPurchaseId" in (${ofCode})`,
  );
  harnessExec(`delete from "PlanPurchase" where "promoCodeId" = ${usedId}`);
  harnessExec(`delete from "PromoCode" where id = ${usedId}`);
  if (madeWinback)
    harnessExec(`delete from "PromoCode" where id = ${winbackId}`);
  console.log(`PROMO_EDIT_DELETE_API_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
