import {
  backupKeyPrefix,
  DEFAULT_BACKUP_PREFIX,
  requireBackupKeyPrefix,
} from './backup-prefix.logic';

describe('backupKeyPrefix', () => {
  it('is database-backups when the variable is unset or blank', () => {
    expect(backupKeyPrefix(undefined)).toBe(DEFAULT_BACKUP_PREFIX);
    expect(backupKeyPrefix('')).toBe('database-backups');
    expect(backupKeyPrefix('   ')).toBe('database-backups');
  });

  it('keeps a development prefix and drops surrounding slashes', () => {
    expect(backupKeyPrefix('database-backups-dev')).toBe(
      'database-backups-dev',
    );
    expect(backupKeyPrefix(' /database-backups-dev/ ')).toBe(
      'database-backups-dev',
    );
    expect(backupKeyPrefix('dev/laptop_1')).toBe('dev/laptop_1');
  });

  it('refuses a wrong value instead of falling back to the production folder', () => {
    for (const bad of ['a b', 'dev//x', '../x', 'a/..', '/', 'dev?x', 'a\\b']) {
      expect(backupKeyPrefix(bad)).toBeNull();
    }
    expect(() => requireBackupKeyPrefix('a b')).toThrow(/R2_BACKUP_PREFIX/);
  });
});
