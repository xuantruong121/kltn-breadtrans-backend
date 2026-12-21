import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { StoryOpenGuard, isStoryOpen } from './story.access';
import { StoryController } from './story.controller';

describe('isStoryOpen', () => {
  it('is open on a developer machine and in tests', () => {
    expect(isStoryOpen({})).toBe(true);
    expect(isStoryOpen({ NODE_ENV: 'development' })).toBe(true);
    expect(isStoryOpen({ NODE_ENV: 'test' })).toBe(true);
  });

  it('is shut in production until the owner turns it on', () => {
    expect(isStoryOpen({ NODE_ENV: 'production' })).toBe(false);
    expect(isStoryOpen({ NODE_ENV: 'production', STORY_ENABLED: '' })).toBe(
      false,
    );
    expect(isStoryOpen({ NODE_ENV: 'production', STORY_ENABLED: 'yes' })).toBe(
      false,
    );
    expect(isStoryOpen({ NODE_ENV: 'production', STORY_ENABLED: 'true' })).toBe(
      true,
    );
    expect(
      isStoryOpen({ NODE_ENV: 'production', STORY_ENABLED: ' TRUE ' }),
    ).toBe(true);
  });

  it('can be shut anywhere with STORY_ENABLED=false', () => {
    expect(
      isStoryOpen({ NODE_ENV: 'development', STORY_ENABLED: 'false' }),
    ).toBe(false);
  });
});

describe('StoryOpenGuard', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('lets a request through when open', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.STORY_ENABLED;
    expect(new StoryOpenGuard().canActivate()).toBe(true);
  });

  it('answers 404 when shut', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.STORY_ENABLED;
    expect(() => new StoryOpenGuard().canActivate()).toThrow(NotFoundException);
  });
});

describe('StoryController', () => {
  const proto = StoryController.prototype as unknown as Record<string, unknown>;
  const routes = Object.getOwnPropertyNames(proto).filter(
    (n) => n !== 'constructor' && typeof proto[n] === 'function',
  );

  it('keeps the open check on every route except status', () => {
    expect(routes).toContain('status');
    for (const name of routes.filter((n) => n !== 'status')) {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        proto[name] as object,
      ) as unknown[] | undefined;
      expect({ name, guarded: guards?.includes(StoryOpenGuard) }).toEqual({
        name,
        guarded: true,
      });
    }
  });

  it('answers status even when the game is shut', () => {
    const controller = new StoryController({} as never);
    expect(controller.status()).toEqual({ open: isStoryOpen(process.env) });
  });
});
