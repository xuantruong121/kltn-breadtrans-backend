import { SetMetadata } from '@nestjs/common';

export const AUDIT_VIEW_KEY = 'auditView';

/**
 * Admin-only GET routes are not logged, since stats and catalogue reads would
 * only fill the table. Tag a read with this when it shows a learner's personal
 * data: AdminAuditInterceptor then logs it like a write.
 */
export const AuditView = () => SetMetadata(AUDIT_VIEW_KEY, true);
