import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRedis } from '@nestjs-modules/ioredis';
import Redis from 'ioredis';

import { PrismaService } from '../../prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { getLearnerDayKey } from '../../common/time/business-time.util';
import {
  buildIpaRequest,
  dictionaryIpa,
  IPA_CACHE_TTL_SECONDS,
  IPA_MODEL_CALLS_PER_DAY,
  ipaCacheKey,
  ipaDailyCallsKey,
  normalizeIpaWords,
  parseIpaReply,
  plainR,
} from './word-ipa.logic';

/**
 * IPA of the words under a graded Speaking answer: the dictionary first, then
 * the model, cached per word so a word is transcribed once for everybody. It
 * never fails the page: whatever cannot be answered is left out of the result.
 */
@Injectable()
export class WordIpaService {
  private readonly logger = new Logger(WordIpaService.name);

  constructor(
    private readonly aiService: AiService,
    private readonly prisma: PrismaService,
    @Optional() @InjectRedis() private readonly redis?: Redis,
  ) {}

  async lookup(
    userId: number,
    rawWords: unknown,
  ): Promise<Record<string, string>> {
    const words = normalizeIpaWords(rawWords);
    if (!words.length) return {};

    const known = await this.fromDictionary(words);
    const rest = words.filter((word) => !(word in known));
    const others = rest.length ? await this.fromCacheOrModel(userId, rest) : {};
    return Object.fromEntries(
      Object.entries({ ...known, ...others }).map(([word, ipa]) => [
        word,
        plainR(ipa),
      ]),
    );
  }

  private async fromDictionary(words: string[]) {
    try {
      return dictionaryIpa(
        await this.prisma.dictionaryEntry.findMany({
          where: {
            headword: { in: words },
            status: 'APPROVED',
            ipaUs: { not: null },
          },
          select: { headword: true, ipaUs: true },
        }),
      );
    } catch (error) {
      this.logger.warn(
        `IPA dictionary read failed: ${(error as Error).message}`,
      );
      return {};
    }
  }

  private async fromCacheOrModel(
    userId: number,
    words: string[],
  ): Promise<Record<string, string>> {
    // Without the cache nothing is stored and no allowance can be counted.
    if (!this.redis) return {};

    const result: Record<string, string> = {};
    let cached: Array<string | null> = [];
    try {
      cached = await this.redis.mget(...words.map(ipaCacheKey));
    } catch (error) {
      this.logger.warn(`IPA cache read failed: ${(error as Error).message}`);
      return {};
    }
    words.forEach((word, index) => {
      const value = cached[index];
      if (value) result[word] = value;
    });

    const missing = words.filter((word) => !(word in result));
    if (!missing.length) return result;

    try {
      const key = ipaDailyCallsKey(userId, getLearnerDayKey());
      const calls = await this.redis.incr(key);
      if (calls === 1) await this.redis.expire(key, 2 * 86_400);
      if (calls > IPA_MODEL_CALLS_PER_DAY) return result;

      const { text } = await this.aiService.generateStructuredJson(
        buildIpaRequest(missing),
      );
      const fresh = parseIpaReply(text, missing);
      for (const [word, ipa] of Object.entries(fresh)) {
        result[word] = ipa;
        await this.redis.set(
          ipaCacheKey(word),
          ipa,
          'EX',
          IPA_CACHE_TTL_SECONDS,
        );
      }
    } catch (error) {
      this.logger.warn(`IPA lookup failed: ${(error as Error).message}`);
    }
    return result;
  }
}
