-- A push subscription knows its device, so signing the device out removes it.
ALTER TABLE "PushSubscription" ADD COLUMN "deviceId" TEXT;
