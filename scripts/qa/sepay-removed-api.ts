/**
 * SePay removal over HTTP on the disposable harness only (:3101), 2026-12-15.
 * - the SePay webhook route is gone (404);
 * - the PayOS webhook route is still there: the GET probe answers
 *   { success: true } and an unsigned POST is refused by the handler, not by
 *   the router (any status except 404).
 * The purchase flow with the manual path cannot run here (PayOS is always
 * injected, so no bank details are offered); unit tests cover it.
 */
import { BE, check, failureCount } from './harness-api';

async function raw(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BE}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text };
}

async function main() {
  console.log('\n== SePay removed, PayOS kept');

  const sepay = await raw('POST', '/payments/webhooks/sepay', {
    id: 1,
    transferAmount: 1000,
    content: 'BTP0000',
  });
  check(
    'POST /payments/webhooks/sepay is 404',
    sepay.status === 404,
    `${sepay.status}`,
  );

  const sepayApi = await raw('POST', '/api/payments/webhooks/sepay', {});
  check(
    'POST /api/payments/webhooks/sepay is 404',
    sepayApi.status === 404,
    `${sepayApi.status}`,
  );

  const probe = await raw('GET', '/api/payments/payos/webhook');
  check(
    'GET payos webhook probe is 200',
    probe.status === 200,
    `${probe.status}`,
  );
  check(
    'probe answers { success: true }',
    probe.text.includes('"success":true'),
    probe.text,
  );

  const garbage = await raw('POST', '/api/payments/payos/webhook', {
    garbage: true,
  });
  console.log(
    `   payos webhook with garbage -> ${garbage.status} ${garbage.text.slice(0, 120)}`,
  );
  check(
    'POST payos webhook with garbage is refused by the handler, not 404',
    garbage.status !== 404 && garbage.status >= 400,
    `${garbage.status}`,
  );

  console.log(`\nfailures=${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
