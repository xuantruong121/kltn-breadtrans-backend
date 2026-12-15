/**
 * What the admin audit log keeps of a request body or its route params.
 * Pure: no Nest, no Prisma. A value under a key that can carry a secret is
 * hidden, long text and long lists are cut, and the whole thing is held to a
 * size cap, so the log is useful without becoming a second copy of the data.
 */

// Specific on purpose: a bare "pass" or "key" would hide content fields such
// as `passage` and `keywords`, which an audit of content edits must show.
const SECRET_KEY =
  /password|passwd|passphrase|token|secret|authorization|cookie|api[-_]?key|private[-_]?key|access[-_]?key|otp|signature|credential/i;
const REDACTED = '[redacted]';
const MAX_STRING = 200;
const MAX_ITEMS = 10;
const MAX_DEPTH = 3;
export const AUDIT_MAX_BYTES = 4096;

function shorten(value: unknown, depth: number): unknown {
  if (typeof value === 'string')
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}… (${value.length} ký tự)`
      : value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return String(value);
  // A container at the depth limit (this also ends any cycle).
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) {
    const kept = value
      .slice(0, MAX_ITEMS)
      .map((item) => shorten(item, depth + 1));
    if (value.length > MAX_ITEMS)
      kept.push(`[…${value.length - MAX_ITEMS} more]`);
    return kept;
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>))
    out[key] = SECRET_KEY.test(key) ? REDACTED : shorten(inner, depth + 1);
  return out;
}

/** The audit-safe copy of `value`; `null` for nothing. Never throws. */
export function redactForAudit(
  value: unknown,
  maxBytes = AUDIT_MAX_BYTES,
): unknown {
  try {
    const safe = shorten(value, 0);
    if (JSON.stringify(safe ?? null).length <= maxBytes) return safe;
    return safe && typeof safe === 'object' && !Array.isArray(safe)
      ? { truncated: true, keys: Object.keys(safe) }
      : { truncated: true };
  } catch {
    return { truncated: true };
  }
}
