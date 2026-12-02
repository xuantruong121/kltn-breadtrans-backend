import { DatabaseBackupR2SyncService } from './database-backup-r2-sync.service';

describe('DatabaseBackupR2SyncService', () => {
  let service: DatabaseBackupR2SyncService;
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    service = new DatabaseBackupR2SyncService();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('hasUnsyncedLocalDumps (hourly local-only check)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { join } = require('path') as typeof import('path');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { tmpdir } = require('os') as typeof import('os');
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(join(tmpdir(), 'r2-pending-'));
      jest.spyOn(service, 'getBackupDirs').mockReturnValue([dir]);
      jest
        .spyOn(service, 'getCatalogPath')
        .mockReturnValue(join(dir, 'backup-catalog.json'));
    });
    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const catalog = (backups: object[]) =>
      fs.writeFileSync(
        join(dir, 'backup-catalog.json'),
        JSON.stringify({ schemaVersion: 1, updatedAt: '', backups }),
      );

    it('is false with no dump, or only empty and partial files', () => {
      expect(service.hasUnsyncedLocalDumps()).toBe(false);
      fs.writeFileSync(join(dir, 'kltn_db_20261116_170000.dump'), '');
      fs.writeFileSync(join(dir, 'kltn_db_20261116_170001.dump.partial'), 'x');
      expect(service.hasUnsyncedLocalDumps()).toBe(false);
    });

    it('is true for a dump the catalog has not seen uploaded at that size', () => {
      fs.writeFileSync(join(dir, 'kltn_db_20261116_170000.dump'), 'abcd');
      expect(service.hasUnsyncedLocalDumps()).toBe(true);
      catalog([
        {
          dumpFile: 'kltn_db_20261116_170000.dump',
          r2UploadVerified: true,
          bytes: 3,
        },
      ]);
      expect(service.hasUnsyncedLocalDumps()).toBe(true);
    });

    it('is false once every dump is recorded as uploaded', () => {
      fs.writeFileSync(join(dir, 'kltn_db_20261116_170000.dump'), 'abcd');
      catalog([
        {
          dumpFile: 'kltn_db_20261116_170000.dump',
          r2UploadVerified: true,
          bytes: 4,
        },
      ]);
      expect(service.hasUnsyncedLocalDumps()).toBe(false);
    });
  });

  describe('getClient validation', () => {
    it('returns null if any R2_BACKUP credential is missing', () => {
      delete process.env.R2_BACKUP_BUCKET_NAME;
      expect(service.getClient()).toBeNull();
    });

    it('returns null and rejects if backup bucket equals public media bucket', () => {
      process.env.R2_BACKUP_BUCKET_NAME = 'same-bucket';
      process.env.R2_BUCKET_NAME = 'same-bucket';
      process.env.R2_BACKUP_ENDPOINT =
        'https://account.r2.cloudflarestorage.com';
      process.env.R2_BACKUP_ACCESS_KEY_ID = 'key';
      process.env.R2_BACKUP_SECRET_ACCESS_KEY = 'secret';

      expect(service.getClient()).toBeNull();
    });

    it('returns null if R2_BACKUP_ENDPOINT contains a bucket pathname', () => {
      process.env.R2_BACKUP_BUCKET_NAME = 'backup-bucket';
      process.env.R2_BUCKET_NAME = 'media-bucket';
      process.env.R2_BACKUP_ENDPOINT =
        'https://account.r2.cloudflarestorage.com/backup-bucket';
      process.env.R2_BACKUP_ACCESS_KEY_ID = 'key';
      process.env.R2_BACKUP_SECRET_ACCESS_KEY = 'secret';

      expect(service.getClient()).toBeNull();
    });

    it('instantiates S3Client when configuration is valid root endpoint', () => {
      process.env.R2_BACKUP_BUCKET_NAME = 'backup-bucket';
      process.env.R2_BUCKET_NAME = 'media-bucket';
      process.env.R2_BACKUP_ENDPOINT =
        'https://account.r2.cloudflarestorage.com';
      process.env.R2_BACKUP_ACCESS_KEY_ID = 'key';
      process.env.R2_BACKUP_SECRET_ACCESS_KEY = 'secret';

      const client = service.getClient();
      expect(client).not.toBeNull();
    });
  });

  describe('classifyDump', () => {
    it('classifies normal timestamped dump as AUTOMATIC', () => {
      const { backupClass, checkpoint, isProtected } = service.classifyDump(
        'kltn_db_20261023_133044.dump',
      );
      expect(backupClass).toBe('AUTOMATIC');
      expect(checkpoint).toBe('scheduled');
      expect(isProtected).toBe(false);
    });

    it('classifies a labelled checkpoint as MANUAL, not AUTOMATIC (2026-11-17)', () => {
      for (const name of [
        'kltn_db_SpeakingExercise_PRE_REFERENCE_AUDIO_20261026_193103.dump',
        'kltn_db_PRE_WRITING_CONTENT_20261029_141714.dump',
      ]) {
        const { backupClass, checkpoint, isProtected } =
          service.classifyDump(name);
        expect(backupClass).toBe('MANUAL');
        expect(checkpoint).toBe('labelled');
        expect(isProtected).toBe(false);
      }
    });

    it('classifies CANONICAL_BASELINE_PROTECTED dump as PROTECTED_BASELINE', () => {
      const { backupClass, checkpoint, isProtected } = service.classifyDump(
        'kltn_db_CANONICAL_BASELINE_PROTECTED_20261023_080526.dump',
      );
      expect(backupClass).toBe('PROTECTED_BASELINE');
      expect(checkpoint).toBe('baseline');
      expect(isProtected).toBe(true);
    });

    it('classifies CLAUDE_HANDOFF_PROTECTED dump as PROTECTED_HANDOFF', () => {
      const { backupClass, checkpoint, isProtected } = service.classifyDump(
        'kltn_db_CLAUDE_HANDOFF_PROTECTED_20261023_080201.dump',
      );
      expect(backupClass).toBe('PROTECTED_HANDOFF');
      expect(checkpoint).toBe('handoff');
      expect(isProtected).toBe(true);
    });

    it('classifies PRE_LEARNER_RECOVERY_PROTECTED dump as PROTECTED_PRE_RECOVERY', () => {
      const { backupClass, checkpoint, isProtected } = service.classifyDump(
        'kltn_db_PRE_LEARNER_RECOVERY_PROTECTED_20261023_081232.dump',
      );
      expect(backupClass).toBe('PROTECTED_PRE_RECOVERY');
      expect(checkpoint).toBe('pre-recovery');
      expect(isProtected).toBe(true);
    });
  });

  describe('computeRemoteKey', () => {
    it('creates automatic path with YYYY/MM/DD prefix', () => {
      const date = new Date(Date.UTC(2026, 9, 23, 12, 0, 0)); // Oct 23, 2026
      const key = service.computeRemoteKey(
        'kltn_db_20261023_133044.dump',
        'AUTOMATIC',
        'scheduled',
        date,
      );
      expect(key).toBe(
        'database-backups/automatic/2026/10/23/kltn_db_20261023_133044.dump',
      );
    });

    it('puts a labelled checkpoint under manual/, out of reach of the automatic prune', () => {
      const date = new Date(Date.UTC(2026, 9, 26, 12, 0, 0));
      const name = 'kltn_db_PRE_WRITING_CONTENT_20261029_141714.dump';
      const { backupClass, checkpoint } = service.classifyDump(name);
      const key = service.computeRemoteKey(name, backupClass, checkpoint, date);
      expect(key).toBe(`database-backups/manual/2026/10/26/${name}`);
      expect(key.startsWith('database-backups/automatic/')).toBe(false);
    });

    it('creates protected baseline path', () => {
      const key = service.computeRemoteKey(
        'breadtrans_db_protected_learner-baseline_20261023.dump',
        'PROTECTED_BASELINE',
        'baseline',
      );
      expect(key).toBe(
        'database-backups/protected/baseline/baseline/breadtrans_db_protected_learner-baseline_20261023.dump',
      );
    });

    it('creates protected handoff path', () => {
      const key = service.computeRemoteKey(
        'breadtrans_db_protected_handoff_20261023.dump',
        'PROTECTED_HANDOFF',
        'handoff-session',
      );
      expect(key).toBe(
        'database-backups/protected/handoff/handoff-session/breadtrans_db_protected_handoff_20261023.dump',
      );
    });
  });

  describe('pruneRemoteAutomaticBackups', () => {
    it('deletes expired automatic backups while preserving PROTECTED files', async () => {
      const deletedKeys: string[] = [];
      const mockClient = {
        // Not an async function: the body only returns values, so `async`
        // tripped require-await. The SDK contract is still honoured by
        // returning promises explicitly.
        send: jest.fn().mockImplementation((command: any) => {
          if (command.constructor.name === 'ListObjectsV2Command') {
            return Promise.resolve({
              Contents: [
                {
                  Key: 'database-backups/automatic/2026/09/01/old_auto.dump',
                  LastModified: new Date(Date.now() - 20 * 24 * 3600 * 1000), // 20 days old
                },
                {
                  Key: 'database-backups/automatic/2026/10/22/new_auto.dump',
                  LastModified: new Date(Date.now() - 1 * 24 * 3600 * 1000), // 1 day old
                },
                {
                  Key: 'database-backups/automatic/2026/09/01/PROTECTED_OLD.dump',
                  LastModified: new Date(Date.now() - 30 * 24 * 3600 * 1000), // 30 days old but PROTECTED
                },
              ],
            });
          }
          if (command.constructor.name === 'DeleteObjectCommand') {
            deletedKeys.push(command.input.Key);
            return Promise.resolve({});
          }
          return Promise.resolve({});
        }),
      } as any;

      const pruned = await service.pruneRemoteAutomaticBackups(
        mockClient,
        'test-bucket',
        14,
      );

      expect(pruned).toEqual([
        'database-backups/automatic/2026/09/01/old_auto.dump',
      ]);
      expect(deletedKeys).toEqual([
        'database-backups/automatic/2026/09/01/old_auto.dump',
      ]);
    });
  });

  describe('R2_BACKUP_PREFIX (development machine writes its own folder)', () => {
    const date = new Date(Date.UTC(2026, 11, 2, 12, 0, 0));

    it('puts all four kinds of key under the configured prefix', () => {
      process.env.R2_BACKUP_PREFIX = 'database-backups-dev';
      const keys = [
        ['AUTOMATIC', 'scheduled', 'automatic/2026/12/02'],
        ['MANUAL', 'labelled', 'manual/2026/12/02'],
        ['PROTECTED_HANDOFF', 'handoff', 'protected/handoff/handoff'],
        ['PROTECTED_BASELINE', 'baseline', 'protected/baseline/baseline'],
      ].map(([backupClass, checkpoint, folder]) => ({
        key: service.computeRemoteKey('x.dump', backupClass, checkpoint, date),
        folder,
      }));
      for (const { key, folder } of keys) {
        expect(key).toBe(`database-backups-dev/${folder}/x.dump`);
      }
    });

    it('prunes only its own automatic folder', async () => {
      process.env.R2_BACKUP_PREFIX = 'database-backups-dev';
      const send = jest.fn().mockResolvedValue({ Contents: [] });
      await service.pruneRemoteAutomaticBackups(
        { send } as never,
        'test-bucket',
        14,
      );
      expect(send.mock.calls[0][0].input.Prefix).toBe(
        'database-backups-dev/automatic/',
      );
    });

    it('refuses to build a client for a prefix that is not valid', () => {
      process.env.R2_BACKUP_BUCKET_NAME = 'test-backup';
      process.env.R2_BACKUP_ENDPOINT = 'https://acc.r2.cloudflarestorage.com';
      process.env.R2_BACKUP_ACCESS_KEY_ID = 'id';
      process.env.R2_BACKUP_SECRET_ACCESS_KEY = 'secret';
      process.env.R2_BUCKET_NAME = 'media';
      process.env.R2_BACKUP_PREFIX = '';
      expect(service.getClient()).not.toBeNull();
      process.env.R2_BACKUP_PREFIX = 'has space';
      expect(service.getClient()).toBeNull();
    });
  });
});
