import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';

/**
 * Whether Thám Tử Bánh Mì is open. It is open on a developer's machine and
 * shut in production until the owner sets STORY_ENABLED=true there (owner,
 * 2026-12-21). STORY_ENABLED=false shuts it anywhere.
 */
export function isStoryOpen(env: {
  NODE_ENV?: string;
  STORY_ENABLED?: string;
}): boolean {
  const flag = env.STORY_ENABLED?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return env.NODE_ENV !== 'production';
}

/** Answers 404 on a shut game, as if the routes did not exist. */
@Injectable()
export class StoryOpenGuard implements CanActivate {
  canActivate(): boolean {
    if (!isStoryOpen(process.env)) {
      throw new NotFoundException('Trò này chưa mở.');
    }
    return true;
  }
}
