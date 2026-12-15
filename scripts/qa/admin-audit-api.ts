/**
 * Admin audit log over HTTP on the disposable harness only (:3101), owner
 * 2026-12-15. The harness database must have the AdminAuditLog migration
 * (`prisma migrate deploy` with an explicit harness DATABASE_URL, never
 * kltn_db).
 * - an admin creating a user leaves one row: who, route, result, and the
 *   password hidden;
 * - a refused request (400) is logged with its status;
 * - a learner calling an admin route gets 403 and leaves no row;
 * - a plain admin GET leaves no row; the learner list (GET /admin/users) does,
 *   with its query;
 * - reading the log does not write to it;
 * - only an admin reads the log; the page size is capped at 100.
 */
import { randomUUID } from 'node:crypto';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';

type Row = {
  id: number;
  actorId: number | null;
  actorEmail: string;
  method: string;
  route: string;
  params: any;
  body: any;
  status: number;
  ip: string | null;
  requestId: string | null;
};

async function rows(token: string, query: string) {
  const res = await call<{ items: Row[]; total: number }>(
    'GET',
    `/admin/audit-logs?${query}`,
    token,
  );
  return res;
}

async function main() {
  console.log('\n== Admin audit log');
  const adminA = await newAdmin('audit-a');
  const adminB = await newAdmin('audit-b');
  const learner = await newStudent('audit-learner');

  // 1. create a user: one row, password hidden
  const newEmail = `audit-new-${randomUUID().slice(0, 8)}@harness.local`;
  const created = await call('POST', '/admin/users', adminA.token, {
    email: newEmail,
    password: 'Abcdef1!xyz',
    role: 'ADMIN',
    fullName: 'Audit New Admin',
  });
  check(
    'admin creates a user (201)',
    created.status === 201,
    `${created.status}`,
  );

  const post = await rows(adminA.token, `actorId=${adminA.userId}&method=POST`);
  check(
    'one POST row for the actor',
    post.data.total === 1,
    `total=${post.data.total}`,
  );
  const row = post.data.items[0];
  check('row names the actor email', row?.actorEmail === adminA.email);
  check(
    'row keeps the route',
    /\/admin\/users$/.test(row?.route ?? ''),
    row?.route,
  );
  check('row has the result status 201', row?.status === 201, `${row?.status}`);
  check(
    'row hides the password',
    row?.body?.password === '[redacted]',
    JSON.stringify(row?.body),
  );
  check('row keeps the role sent', row?.body?.role === 'ADMIN');
  check('row keeps the email sent', row?.body?.email === newEmail);
  check('row has an address', !!row?.ip, `${row?.ip}`);
  check(
    'the password text is nowhere in the row',
    !JSON.stringify(row).includes('Abcdef1!xyz'),
  );

  // 2. a refused request is logged with 400
  const bad = await call('POST', '/admin/users', adminA.token, {
    email: 'not-an-email',
    password: 'x',
    role: 'ADMIN',
    fullName: 'x',
  });
  check('bad body is refused (400)', bad.status === 400, `${bad.status}`);
  const afterBad = await rows(
    adminA.token,
    `actorId=${adminA.userId}&method=POST`,
  );
  const badRow = afterBad.data.items.find((r) => r.status === 400);
  check(
    'the refused request is logged with 400',
    !!badRow,
    `total=${afterBad.data.total}`,
  );
  const errorId = (bad.data as { requestId?: string } | null)?.requestId;
  check(
    'the error answer carries the id of its audit row',
    !!errorId && badRow?.requestId === errorId,
    `error=${errorId} row=${badRow?.requestId}`,
  );
  check(
    'a successful row has a request id too',
    /^[0-9a-f-]{36}$/.test(row?.requestId ?? ''),
    `${row?.requestId}`,
  );

  // 3. a learner on an admin route: 403 and no row
  const refused = await call('POST', '/admin/users', learner.token, {
    email: `x-${randomUUID().slice(0, 6)}@harness.local`,
    password: 'Abcdef1!xyz',
    role: 'ADMIN',
    fullName: 'Nope',
  });
  check(
    'learner gets 403 on an admin route',
    refused.status === 403,
    `${refused.status}`,
  );
  const learnerRows = await rows(adminA.token, `actorId=${learner.userId}`);
  check(
    'learner leaves no row',
    learnerRows.data.total === 0,
    `total=${learnerRows.data.total}`,
  );

  // 4. plain admin GET: no row; learner list: a row with its query
  await call('GET', '/admin/dashboard-stats', adminB.token);
  const bRows0 = await rows(adminB.token, `actorId=${adminB.userId}`);
  check(
    'plain admin GET leaves no row',
    bRows0.data.total === 0,
    `total=${bRows0.data.total}`,
  );
  const list = await call('GET', '/admin/users?role=STUDENT', adminB.token);
  check('admin lists learners (200)', list.status === 200, `${list.status}`);
  const bRows1 = await rows(
    adminB.token,
    `actorId=${adminB.userId}&method=GET`,
  );
  check(
    'the learner list is logged',
    bRows1.data.total === 1,
    `total=${bRows1.data.total}`,
  );
  check(
    'the learner list row keeps the query',
    bRows1.data.items[0]?.params?.query?.role === 'STUDENT',
    JSON.stringify(bRows1.data.items[0]?.params),
  );

  // 5. reading the log does not write to it
  const logReads = await rows(adminA.token, 'route=audit-logs');
  check(
    'reading the log writes no row',
    logReads.data.total === 0,
    `total=${logReads.data.total}`,
  );

  // 6. access and paging
  const byLearner = await call('GET', '/admin/audit-logs', learner.token);
  check(
    'learner cannot read the log (403)',
    byLearner.status === 403,
    `${byLearner.status}`,
  );
  const anon = await call('GET', '/admin/audit-logs');
  check(
    'no token cannot read the log (401)',
    anon.status === 401,
    `${anon.status}`,
  );
  const tooBig = await call(
    'GET',
    '/admin/audit-logs?limit=1000',
    adminA.token,
  );
  check(
    'page size over 100 is refused (400)',
    tooBig.status === 400,
    `${tooBig.status}`,
  );
  const page = await rows(
    adminA.token,
    `actorId=${adminA.userId}&limit=1&page=2`,
  );
  check(
    'second page of one has one row and the full total',
    page.data.items.length === 1 && page.data.total >= 2,
    `items=${page.data.items.length} total=${page.data.total}`,
  );
  const future = await rows(
    adminA.token,
    `from=${encodeURIComponent('2999-01-01T00:00:00Z')}`,
  );
  check(
    'a date range in the future is empty',
    future.data.total === 0,
    `total=${future.data.total}`,
  );

  console.log(`\nFailures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
