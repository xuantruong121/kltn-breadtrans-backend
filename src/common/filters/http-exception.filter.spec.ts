import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { HttpExceptionFilter } from './http-exception.filter';

function run(exception: unknown, requestFields: Record<string, unknown> = {}) {
  const json = jest.fn();
  const response = { status: jest.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({
        method: 'POST',
        url: '/speaking/1/submit',
        ...requestFields,
      }),
    }),
  };
  new HttpExceptionFilter().catch(exception, host as never);
  return json.mock.calls[0][0] as Record<string, unknown>;
}

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`email`) in table "User"',
    { code, clientVersion: '6.2.1' },
  );

describe('HttpExceptionFilter', () => {
  it.each([
    ['P2002', 409, 'DUPLICATE'],
    ['P2003', 409, 'RELATED_CHANGED'],
    ['P2025', 404, 'NOT_FOUND'],
  ])(
    'a database %s is a %d client answer, without the table names (audit A14)',
    (code, status, error) => {
      const body = run(prismaError(code));
      expect(body).toMatchObject({ statusCode: status, error });
      expect(String(body.message)).not.toMatch(/User|email|constraint/i);
    },
  );

  it('answers with the request id an earlier step gave the request', () => {
    const body = run(new HttpException('x', 400), {
      requestId: 'req-from-audit',
    });
    expect(body.requestId).toBe('req-from-audit');
  });

  it('makes its own request id when none was set', () => {
    expect(run(new HttpException('x', 400)).requestId).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });

  it('any other database error stays a 500', () => {
    expect(run(prismaError('P2034'))).toMatchObject({ statusCode: 500 });
  });

  it('keeps which plan ran out of AI gradings, for the notice (owner 2026-11-13)', () => {
    const body = run(
      new HttpException(
        {
          statusCode: 429,
          error: 'AI_QUOTA_EXHAUSTED',
          message: 'Bạn đã dùng hết 10 lượt AI chấm của hôm nay (gói Free).',
          limit: 10,
          currentUsage: 11,
          planCode: 'FREE',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );
    expect(body).toMatchObject({
      statusCode: 429,
      error: 'AI_QUOTA_EXHAUSTED',
      quota: { limit: 10, planCode: 'FREE' },
    });
    expect(body).not.toHaveProperty('currentUsage');
  });

  it('adds nothing to other errors', () => {
    const body = run(new HttpException('Không tìm thấy', HttpStatus.NOT_FOUND));
    expect(body).not.toHaveProperty('quota');
  });

  it('passes a client-facing code through, with the pending-deletion values (owner 2026-11-16)', () => {
    const link = run(
      new HttpException(
        { code: 'ACCOUNT_LINK_REQUIRED', message: 'Hãy xác nhận mật khẩu.' },
        HttpStatus.UNAUTHORIZED,
      ),
    );
    expect(link).toMatchObject({
      code: 'ACCOUNT_LINK_REQUIRED',
      message: 'Hãy xác nhận mật khẩu.',
    });

    const pending = run(
      new HttpException(
        {
          code: 'ACCOUNT_PENDING_DELETION',
          message: 'Tài khoản đang chờ xoá.',
          scheduledAt: '2026-11-23T10:00:00.000Z',
          cancelToken: 'abc',
          secret: 'never sent',
        },
        HttpStatus.FORBIDDEN,
      ),
    );
    expect(pending).toMatchObject({
      code: 'ACCOUNT_PENDING_DELETION',
      scheduledAt: '2026-11-23T10:00:00.000Z',
      cancelToken: 'abc',
    });
    expect(pending).not.toHaveProperty('secret');
  });

  it('keeps the Vietnamese sentence of a 502 an AI draft throws (QA 2026-11-22)', () => {
    const body = run(
      new BadGatewayException(
        'Không thể soạn bài nghe lúc này. Vui lòng thử lại sau.',
      ),
    );
    expect(body).toMatchObject({
      statusCode: 502,
      message: 'Không thể soạn bài nghe lúc này. Vui lòng thử lại sau.',
      error: 'BAD_GATEWAY',
    });
  });

  it('still hides the text of any other 5xx, a 502 in English included', () => {
    for (const exception of [
      new BadGatewayException('upstream said: key AIza... invalid'),
      new InternalServerErrorException('Không hoàn tất được bài nộp.'),
      new Error('Cannot read properties of undefined'),
    ]) {
      const body = run(exception);
      expect(body.message).toBe(
        'Máy chủ gặp sự cố tạm thời. Vui lòng thử lại sau ít phút.',
      );
      expect(body.error).toBe('INTERNAL_ERROR');
    }
  });

  it('sends no code with a plain error', () => {
    const body = run(new HttpException('Không tìm thấy', HttpStatus.NOT_FOUND));
    expect(body).not.toHaveProperty('code');
    expect(body).not.toHaveProperty('cancelToken');
  });
});
