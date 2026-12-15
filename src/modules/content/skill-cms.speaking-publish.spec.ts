import { SkillCmsService } from './skill-cms.service';

const admin = { id: 1, role: 'ADMIN' } as any;

describe('publishing a Speaking practice set needs sample audio', () => {
  const sentence = (id: number, audioUrl: string | null) => ({
    id,
    title: `Câu ${id}`,
    targetText: 'She works at the front desk.',
    taskType: null,
    imageUrl: null,
    stimulusId: null,
    stimulus: null,
    audioUrl,
    order: id,
  });
  const errorsOf = async (scope: string, urls: Array<string | null>) => {
    const prisma = {
      speakingPracticeSet: {
        findUnique: jest.fn().mockResolvedValue({
          id: 's1',
          title: 'Bộ luyện',
          scope,
          exercises: urls.map((url, index) => sentence(index + 1, url)),
        }),
      },
    };
    const result = await new SkillCmsService(prisma as any).validate(
      'speaking',
      's1',
      admin,
    );
    return result.errors.filter((error) => error.includes('audio mẫu'));
  };

  it('names every sentence that has none', async () => {
    expect(
      await errorsOf('SKILL_PRACTICE', ['https://cdn/a.mp3', null, '  ']),
    ).toEqual(['Câu #2: chưa có audio mẫu.', 'Câu #3: chưa có audio mẫu.']);
  });

  it('passes when each sentence has one, uploaded or generated', async () => {
    expect(
      await errorsOf('SKILL_PRACTICE', [
        'https://cdn/a.mp3',
        'premium/speaking/reference/2.r1.mp3',
      ]),
    ).toEqual([]);
  });

  it('asks none of an exam set, where a sample voice would give the answer away', async () => {
    expect(await errorsOf('EXAM_INTERNAL', [null])).toEqual([]);
  });
});
