import { Role } from '@prisma/client';

import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { AdminAuditController } from './admin-audit.controller';

describe('AdminAuditController', () => {
  it('is admin-only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminAuditController)).toEqual([
      Role.ADMIN,
    ]);
  });

  it('hands the query to the service', async () => {
    const list = jest.fn().mockResolvedValue({ items: [], total: 0 });
    const controller = new AdminAuditController({ list } as never);
    const query = { page: 1, limit: 20 };
    await controller.list(query);
    expect(list).toHaveBeenCalledWith(query);
  });
});
