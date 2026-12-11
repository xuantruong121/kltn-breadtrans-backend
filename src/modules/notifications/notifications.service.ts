import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscribeDto, SendPushPayload } from './dto/push-subscription.dto';
import { ACTIVE_ACCOUNT } from '../account/account-deletion.logic';

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const isProd = process.env.NODE_ENV === 'production';
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT || 'mailto:admin@breadtrans.com';

    if (!publicKey || !privateKey) {
      if (isProd) {
        throw new Error(
          '[Security] VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are mandatory in production environment.',
        );
      }
      this.logger.warn(
        '[NotificationsService] VAPID keys not configured in non-production. Web push notifications disabled.',
      );
      return;
    }

    try {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      this.logger.log('VAPID details successfully configured for Web Push.');
    } catch (err) {
      if (isProd) {
        throw new Error(
          `[Security] Invalid VAPID configuration in production: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      this.logger.error('Failed to configure VAPID details:', err);
    }
  }

  async subscribe(userId: number, dto: SubscribeDto, deviceId?: string) {
    try {
      const sub = await (this.prisma as any).pushSubscription.upsert({
        where: { endpoint: dto.endpoint },
        update: {
          userId,
          p256dh: dto.keys.p256dh,
          auth: dto.keys.auth,
          userAgent: dto.userAgent || null,
          deviceId: deviceId ?? null,
        },
        create: {
          userId,
          endpoint: dto.endpoint,
          p256dh: dto.keys.p256dh,
          auth: dto.keys.auth,
          userAgent: dto.userAgent || null,
          deviceId: deviceId ?? null,
        },
      });

      this.logger.log(
        `User #${userId} subscribed to push notifications (ID: ${sub.id}).`,
      );
      return { success: true, message: 'Đăng ký nhận thông báo thành công!' };
    } catch (err) {
      this.logger.error(`Error subscribing user #${userId}:`, err);
      throw err;
    }
  }

  async unsubscribe(endpoint: string, userId: number) {
    try {
      const deleteResult = await (
        this.prisma as any
      ).pushSubscription.deleteMany({
        where: { endpoint, userId },
      });
      this.logger.log(
        `Unsubscribed push endpoint (${deleteResult.count} removed): ${endpoint.substring(0, 30)}...`,
      );
      return { success: true, message: 'Đã hủy đăng ký nhận thông báo.' };
    } catch (err) {
      this.logger.error('Error unsubscribing push endpoint:', err);
      throw err;
    }
  }

  async sendPushToUser(userId: number, payload: SendPushPayload) {
    try {
      // An account waiting for deletion gets no push (owner 2026-11-21). Its
      // subscriptions stay, so push comes back once the deletion is cancelled.
      const subscriptions = await (
        this.prisma as any
      ).pushSubscription.findMany({
        where: { userId, user: ACTIVE_ACCOUNT },
      });

      if (!subscriptions || subscriptions.length === 0) {
        this.logger.debug(
          `User #${userId} has no push subscription to send to.`,
        );
        return { sent: 0, failed: 0 };
      }

      let sentCount = 0;
      let failedCount = 0;

      const formattedPayload = JSON.stringify({
        title: payload.title || 'Thông báo BreadTrans',
        body: payload.body || '',
        icon: payload.icon || '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        url: payload.url || '/',
        data: {
          url: payload.url || '/',
          ...(payload.data || {}),
        },
      });

      for (const sub of subscriptions) {
        const pushSubscriptionObject = {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        };

        try {
          await webpush.sendNotification(
            pushSubscriptionObject,
            formattedPayload,
          );
          sentCount++;
        } catch (err: any) {
          failedCount++;
          // Handle 410 Gone / 404 Not Found (expired / uninstalled) or invalid keys
          const isInvalid =
            err.statusCode === 410 ||
            err.statusCode === 404 ||
            sub.endpoint.includes('example.com') ||
            String(err?.message || '').includes('65 bytes long');

          if (isInvalid) {
            this.logger.warn(
              `Subscription ${sub.id} is invalid or expired (${err.statusCode || err.message}). Cleaning up from DB.`,
            );
            await (this.prisma as any).pushSubscription.delete({
              where: { id: sub.id },
            });
          } else {
            this.logger.error(
              `Failed to send push notification to sub ${sub.id}:`,
              err.message || err,
            );
          }
        }
      }

      this.logger.log(
        `Push sent to user #${userId}: ${sentCount} succeeded, ${failedCount} failed.`,
      );
      return { sent: sentCount, failed: failedCount };
    } catch (err) {
      this.logger.error(`Error sending push to user #${userId}:`, err);
      return { sent: 0, failed: 0 };
    }
  }

  async sendPushToMultipleUsers(userIds: number[], payload: SendPushPayload) {
    const results = await Promise.allSettled(
      userIds.map((uid) => this.sendPushToUser(uid, payload)),
    );
    return results;
  }

  async createNotification(data: {
    userId: number;
    type: string;
    title: string;
    body: string;
    url?: string;
  }) {
    return await this.prisma.notification.create({
      data: {
        userId: data.userId,
        type: data.type,
        title: data.title,
        body: data.body,
        url: data.url || null,
      },
    });
  }

  /**
   * The inbox, newest first. With `page` (1-based) it serves numbered pages
   * and the total, for the notifications page; a page past the end falls back
   * to the last one (the last item of the last page was just deleted).
   * Without `page` it pages by cursor, for the header bell.
   */
  async getInbox(
    userId: number,
    limit = 20,
    cursor?: number,
    filter: 'all' | 'unread' | 'read' = 'all',
    page?: number,
  ) {
    const take = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const cursorNum = cursor ? Number(cursor) : undefined;
    const normalizedFilter =
      filter === 'unread' || filter === 'read' ? filter : 'all';
    const where = {
      userId,
      ...(normalizedFilter === 'unread' ? { isRead: false } : {}),
      ...(normalizedFilter === 'read' ? { isRead: true } : {}),
    };
    // The id breaks ties between notifications created in the same instant.
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

    const pageNum = Math.floor(Number(page));
    if (page !== undefined && Number.isFinite(pageNum)) {
      const total = await this.prisma.notification.count({ where });
      const totalPages = Math.max(1, Math.ceil(total / take));
      const current = Math.min(Math.max(1, pageNum), totalPages);
      const items = await this.prisma.notification.findMany({
        where,
        skip: (current - 1) * take,
        take,
        orderBy,
      });
      return {
        items,
        nextCursor: null,
        page: current,
        pageSize: take,
        total,
        totalPages,
      };
    }

    const items = await this.prisma.notification.findMany({
      where,
      take: take + 1,
      cursor: cursorNum ? { id: cursorNum } : undefined,
      skip: cursorNum ? 1 : 0,
      orderBy,
    });

    // One extra row tells whether there is more. The next page starts after
    // the last row kept here (the cursor row itself is skipped), so the cursor
    // is that row's id, not the extra row's.
    let nextCursor: number | null = null;
    if (items.length > take) {
      items.pop();
      nextCursor = items[items.length - 1]?.id ?? null;
    }

    return {
      items,
      nextCursor,
    };
  }

  async getUnreadCount(userId: number) {
    const count = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { count };
  }

  async markRead(userId: number, id: number) {
    const notif = await this.prisma.notification.findFirst({
      where: { id, userId },
    });
    if (!notif) {
      return { success: false, message: 'Thông báo không tồn tại' };
    }
    const updated = await this.prisma.notification.update({
      where: { id },
      data: { isRead: true },
    });
    return { success: true, notification: updated };
  }

  async markAllRead(userId: number) {
    const res = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });
    return { success: true, count: res.count };
  }

  async markMessageNotificationsRead(userId: number, url: string) {
    return this.prisma.notification.updateMany({
      where: { userId, type: 'NEW_MESSAGE', url, isRead: false },
      data: { isRead: true },
    });
  }

  async deleteNotification(userId: number, id: number) {
    const result = await this.prisma.notification.deleteMany({
      where: { id, userId },
    });
    if (result.count === 0) {
      return { success: false, message: 'Thông báo không tồn tại' };
    }
    return { success: true, id };
  }
}
