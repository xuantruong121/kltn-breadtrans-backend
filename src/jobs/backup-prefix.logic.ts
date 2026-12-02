/**
 * Which "folder" of the R2 backup bucket this environment writes to.
 *
 * Production leaves R2_BACKUP_PREFIX unset and keeps `database-backups`. A
 * development machine sets its own (`database-backups-dev`): both machines
 * dump a database called kltn_db at 00:01 with file names that differ only to
 * the second, so sharing a prefix let one overwrite the other's backup
 * (owner 2026-12-02).
 */
export const DEFAULT_BACKUP_PREFIX = 'database-backups';

const SEGMENTS = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/**
 * The prefix without surrounding slashes, or null for a value that must not be
 * used. A wrong value is never replaced by the default: that would send a
 * development dump into the production folder without anyone noticing.
 */
export function backupKeyPrefix(
  raw: string | undefined = process.env.R2_BACKUP_PREFIX,
): string | null {
  const value = (raw ?? '').trim();
  if (!value) return DEFAULT_BACKUP_PREFIX;
  const prefix = value.replace(/^\/+|\/+$/g, '');
  if (!SEGMENTS.test(prefix) || prefix.includes('..')) return null;
  return prefix;
}

/** The same, for code that has nothing sensible to do without a prefix. */
export function requireBackupKeyPrefix(
  raw: string | undefined = process.env.R2_BACKUP_PREFIX,
): string {
  const prefix = backupKeyPrefix(raw);
  if (!prefix) {
    throw new Error(
      `REFUSING R2 BACKUP: R2_BACKUP_PREFIX "${raw}" is not a valid key prefix (letters, digits, . _ - and /).`,
    );
  }
  return prefix;
}
