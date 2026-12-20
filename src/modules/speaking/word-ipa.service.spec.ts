import { WordIpaService } from './word-ipa.service';
import { getLearnerDayKey } from '../../common/time/business-time.util';
import { IPA_MODEL_CALLS_PER_DAY, ipaDailyCallsKey } from './word-ipa.logic';

function fakeRedis(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const counters = new Map<string, number>();
  return {
    store,
    counters,
    mget: jest.fn((...keys: string[]) =>
      Promise.resolve(keys.map((k) => store.get(k) ?? null)),
    ),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    incr: jest.fn((key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return Promise.resolve(next);
    }),
    expire: jest.fn(() => Promise.resolve(1)),
  };
}

const reply = (items: Array<{ word: string; ipa: string }>) =>
  jest.fn().mockResolvedValue({ text: JSON.stringify({ items }), model: 'm' });

function fakePrisma(rows: Array<{ headword: string; ipaUs: string }> = []) {
  return {
    dictionaryEntry: { findMany: jest.fn().mockResolvedValue(rows) },
  };
}

describe('WordIpaService', () => {
  it('answers cached words without calling the model', async () => {
    const redis = fakeRedis({ 'speaking:ipa:v1:tour': '/tʊr/' });
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
      redis as never,
    );
    expect(await service.lookup(1, ['Tour', 'tour'])).toEqual({
      tour: '/tʊr/',
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it('asks the model once for the missing words and caches what passes', async () => {
    const redis = fakeRedis({ 'speaking:ipa:v1:the': '/ðə/' });
    const generate = reply([
      { word: 'tour', ipa: '/tʊr/' },
      { word: 'city', ipa: 'ˈsɪti' },
      { word: 'bad', ipa: 'not ipa 123' },
      { word: 'unasked', ipa: '/ʌn/' },
    ]);
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
      redis as never,
    );
    const result = await service.lookup(1, ['the', 'tour', 'city', 'bad']);
    expect(result).toEqual({ the: '/ðə/', tour: '/tʊr/', city: '/ˈsɪti/' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(JSON.parse(generate.mock.calls[0][0].prompt)).toEqual({
      words: ['tour', 'city', 'bad'],
    });
    expect(redis.store.get('speaking:ipa:v1:city')).toBe('/ˈsɪti/');
    expect(redis.store.has('speaking:ipa:v1:bad')).toBe(false);
    expect(redis.store.has('speaking:ipa:v1:unasked')).toBe(false);
  });

  it('a model failure still returns the cached words and does not throw', async () => {
    const redis = fakeRedis({ 'speaking:ipa:v1:the': '/ðə/' });
    const service = new WordIpaService(
      {
        generateStructuredJson: jest.fn().mockRejectedValue(new Error('quota')),
      } as never,
      fakePrisma() as never,
      redis as never,
    );
    expect(await service.lookup(1, ['the', 'tour'])).toEqual({ the: '/ðə/' });
  });

  it('past the daily allowance only cached words are answered', async () => {
    const redis = fakeRedis({ 'speaking:ipa:v1:the': '/ðə/' });
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
      redis as never,
    );
    // This learner has used up today's allowance.
    redis.counters.set(
      ipaDailyCallsKey(7, getLearnerDayKey()),
      IPA_MODEL_CALLS_PER_DAY,
    );
    expect(await service.lookup(7, ['the', 'tour'])).toEqual({ the: '/ðə/' });
    expect(generate).not.toHaveBeenCalled();
    // Another learner is not affected.
    generate.mockResolvedValue({
      text: JSON.stringify({ items: [{ word: 'tour', ipa: '/tʊr/' }] }),
      model: 'm',
    });
    expect(await service.lookup(8, ['tour'])).toEqual({ tour: '/tʊr/' });
  });

  it('input that is not a list of words is answered with nothing', async () => {
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
      fakeRedis() as never,
    );
    expect(await service.lookup(1, 'tour')).toEqual({});
    expect(await service.lookup(1, ['5:00', 'a b'])).toEqual({});
    expect(generate).not.toHaveBeenCalled();
  });

  it('without a cache nothing is asked of the model', async () => {
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
    );
    expect(await service.lookup(1, ['tour'])).toEqual({});
    expect(generate).not.toHaveBeenCalled();
  });

  it('an unreadable cache returns nothing instead of failing', async () => {
    const redis = fakeRedis();
    redis.mget.mockRejectedValue(new Error('down'));
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma() as never,
      redis as never,
    );
    expect(await service.lookup(1, ['tour'])).toEqual({});
    expect(generate).not.toHaveBeenCalled();
  });

  it('takes a word from the dictionary and asks the model only for the rest', async () => {
    const redis = fakeRedis({ 'speaking:ipa:v1:gate': '/old/' });
    const prisma = fakePrisma([
      { headword: 'gate', ipaUs: '/ɡeɪt/' },
      { headword: 'gate', ipaUs: 'ɡeɪt' },
    ]);
    const generate = reply([{ word: 'passes', ipa: '/ˈpæsɪz/' }]);
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      prisma as never,
      redis as never,
    );
    expect(await service.lookup(1, ['Gate', 'passes'])).toEqual({
      gate: '/ɡeɪt/',
      passes: '/ˈpæsɪz/',
    });
    expect(JSON.parse(generate.mock.calls[0][0].prompt)).toEqual({
      words: ['passes'],
    });
    expect(prisma.dictionaryEntry.findMany).toHaveBeenCalledWith({
      where: {
        headword: { in: ['gate', 'passes'] },
        status: 'APPROVED',
        ipaUs: { not: null },
      },
      select: { headword: true, ipaUs: true },
    });
  });

  it('leaves a word read two ways to the model', async () => {
    const generate = reply([{ word: 'project', ipa: '/ˈprɑːdʒekt/' }]);
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma([
        { headword: 'project', ipaUs: '/ˈprɑːdʒekt/' },
        { headword: 'project', ipaUs: '/prəˈdʒekt/' },
      ]) as never,
      fakeRedis() as never,
    );
    expect(await service.lookup(1, ['project'])).toEqual({
      project: '/ˈprɑːdʒekt/',
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('writes r one way whichever source it came from', async () => {
    const service = new WordIpaService(
      { generateStructuredJson: reply([]) } as never,
      fakePrisma() as never,
      fakeRedis({ 'speaking:ipa:v1:ready': '/ˈɹɛdi/' }) as never,
    );
    expect(await service.lookup(1, ['ready'])).toEqual({ ready: '/ˈrɛdi/' });
  });

  it('still answers when the dictionary cannot be read', async () => {
    const prisma = fakePrisma();
    prisma.dictionaryEntry.findMany.mockRejectedValue(new Error('db down'));
    const service = new WordIpaService(
      { generateStructuredJson: jest.fn() } as never,
      prisma as never,
      fakeRedis({ 'speaking:ipa:v1:the': '/ðə/' }) as never,
    );
    expect(await service.lookup(1, ['the'])).toEqual({ the: '/ðə/' });
  });

  it('answers dictionary words with no cache at all', async () => {
    const generate = jest.fn();
    const service = new WordIpaService(
      { generateStructuredJson: generate } as never,
      fakePrisma([{ headword: 'gate', ipaUs: '/ɡeɪt/' }]) as never,
    );
    expect(await service.lookup(1, ['gate', 'tour'])).toEqual({
      gate: '/ɡeɪt/',
    });
    expect(generate).not.toHaveBeenCalled();
  });
});
