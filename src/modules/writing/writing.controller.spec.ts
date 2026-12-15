import { Test, TestingModule } from '@nestjs/testing';
import { WritingController } from './writing.controller';
import { WritingService } from './writing.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AiRateLimitGuard } from '../../common/guards/ai-rate-limit.guard';

describe('WritingController', () => {
  let controller: WritingController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WritingController],
      providers: [{ provide: WritingService, useValue: {} }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AiRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<WritingController>(WritingController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('leaves the daily AI grading of the four writing routes to the service', () => {
    // The service takes it after it knows the answer is not an earlier one.
    for (const handler of [
      controller.submitWriting,
      controller.reviseWriting,
      controller.submitWritingPart2,
      controller.submitWritingPart3,
    ]) {
      const guards = Reflect.getMetadata('__guards__', handler) ?? [];
      expect(guards).toContain(JwtAuthGuard);
      expect(guards).not.toContain(AiRateLimitGuard);
    }
  });
});
