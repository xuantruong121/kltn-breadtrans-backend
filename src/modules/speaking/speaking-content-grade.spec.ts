import type { PronunciationFeedback } from '../ai/strategies/ai-evaluator.interface';
import {
  buildSpeakingContentRequest,
  combineSpeakingScores,
  gradeFreeAnswerContent,
  parseSpeakingContentGrade,
} from './speaking-content-grade';

// Owner 2026-11-13: "Where do we meet the tour guide?" answered with
// something else scored 6.9 on pronunciation alone.
const task = {
  taskType: 'RESPOND_TO_QUESTION',
  targetText: 'Where do we meet the tour guide?',
};
const pronunciation: PronunciationFeedback = {
  overallScore: 6.9,
  clarity: 'Good',
  feedback: 'Điểm phát âm: 6.9/10.',
  problematicWords: [],
  suggestions: ['Nhấn rõ âm cuối.'],
  accuracyScore: 67,
  fluencyScore: 70,
  transcript: 'I like to eat pizza with my friends on Sunday.',
};
const reply = (o: Record<string, unknown>) => () =>
  Promise.resolve({ text: JSON.stringify(o) });

describe('free speaking answer content', () => {
  it('an off-topic answer totals at most 3 and says why', async () => {
    const fb = await gradeFreeAnswerContent(
      reply({
        taskRelevance: 'OFF_TOPIC',
        contentScore: 6,
        comment:
          'Câu trả lời nói về sở thích ăn uống, chưa nói nơi gặp hướng dẫn viên.',
      }),
      task,
      pronunciation,
    );
    expect(fb.overallScore).toBe(3);
    expect(fb.pronunciationScore).toBe(6.9);
    expect(fb.contentScore).toBe(2);
    expect(fb.contentRelevance).toBe('OFF_TOPIC');
    expect(fb.feedback).toMatch(/tối đa 3/);
    expect(fb.suggestions[0]).toMatch(/trả lời đúng điều được hỏi/);
    expect(fb.clarity).toBe('Poor');
  });

  it('an answer on the task totals the mean of pronunciation and content', async () => {
    const fb = await gradeFreeAnswerContent(
      reply({
        taskRelevance: 'ON_TASK',
        contentScore: 8,
        comment: 'Câu trả lời nêu rõ nơi gặp, nên thêm giờ gặp cho đầy đủ.',
      }),
      task,
      {
        ...pronunciation,
        transcript: 'We meet the guide in front of the hotel.',
      },
    );
    expect(fb.overallScore).toBe(7.5);
    expect(fb.contentStatus).toBe('GRADED');
    expect(fb.scoreVersion).toBe('v2-content');
  });

  it('a failed or malformed grade leaves pronunciation alone, labelled, never a number', async () => {
    const failed = await gradeFreeAnswerContent(
      () =>
        Promise.reject(
          Object.assign(new Error('quota'), { code: 'PROVIDER_UNAVAILABLE' }),
        ),
      task,
      pronunciation,
    );
    expect(failed.overallScore).toBe(6.9);
    expect(failed.contentStatus).toBe('UNAVAILABLE');
    expect(failed.contentScore).toBeUndefined();
    expect(failed.feedback).toMatch(/chưa chấm được nội dung/);

    expect(parseSpeakingContentGrade('not json').status).toBe('UNAVAILABLE');
    expect(
      parseSpeakingContentGrade(
        JSON.stringify({
          taskRelevance: 'ON_TASK',
          contentScore: 12,
          comment: 'Câu trả lời tốt.',
        }),
      ).status,
    ).toBe('UNAVAILABLE');
    expect(
      parseSpeakingContentGrade(
        JSON.stringify({
          taskRelevance: 'ON_TASK',
          contentScore: 7,
          comment: 'Good answer overall.',
        }),
      ).status,
    ).toBe('UNAVAILABLE');
  });

  it('silence or an empty transcript is not sent for grading', async () => {
    const generate = jest.fn();
    const silent = { ...pronunciation, transcript: '' };
    expect(await gradeFreeAnswerContent(generate, task, silent)).toBe(silent);
    expect(generate).not.toHaveBeenCalled();
  });

  // Owner 2026-12-16: the grader never saw the picture, so reading the
  // instruction aloud scored well and a true description could be off topic.
  it('a picture task sends the picture and grades against it', () => {
    const request = buildSpeakingContentRequest(
      {
        taskType: 'DESCRIBE_PICTURE',
        targetText: 'Describe the picture.',
        imageUrl: 'https://example.test/office.png',
      },
      'A man is pointing at a chart.',
    );
    expect(request.imageUrl).toBe('https://example.test/office.png');
    const body = JSON.parse(request.prompt) as { guide: string };
    expect(body.guide).toMatch(/attached/);
    expect(body.guide).toMatch(/OFF_TOPIC/);
    expect(body.guide).not.toMatch(/cannot see/);
  });

  it('a picture task without a stored picture is not told one is attached', () => {
    const request = buildSpeakingContentRequest(
      {
        taskType: 'DESCRIBE_PICTURE',
        targetText: 'Describe it.',
        imageUrl: null,
      },
      'A man is standing.',
    );
    expect(request.imageUrl).toBeUndefined();
    expect(JSON.parse(request.prompt).guide).toMatch(/cannot see/);
  });

  it('other task types never send their picture', () => {
    const request = buildSpeakingContentRequest(
      { ...task, imageUrl: 'https://example.test/office.png' },
      'At the hotel.',
    );
    expect(request.imageUrl).toBeUndefined();
  });

  // The model called "three colleagues discussing a document" a perfect
  // description of a presentation, so it must list its mismatches first and
  // the code applies the limit.
  it('a picture request makes the model list what does not match before scoring', () => {
    const request = buildSpeakingContentRequest(
      {
        taskType: 'DESCRIBE_PICTURE',
        targetText: 'Describe the picture.',
        imageUrl: 'https://example.test/office.png',
      },
      'A man is pointing at a chart.',
    );
    expect(request.responseSchema.required).toEqual(
      expect.arrayContaining(['pictureShows', 'mismatches']),
    );
    expect(request.failoverOnTimeout).toBe(false);
  });

  it('an answer with a claim the picture contradicts is partial, at most 6', () => {
    const grade = parseSpeakingContentGrade(
      JSON.stringify({
        mismatches: ['nobody is discussing a document'],
        taskRelevance: 'ON_TASK',
        contentScore: 10,
        grammar: 'OK',
        comment: 'Bạn miêu tả bức tranh rất chính xác và đầy đủ.',
      }),
    );
    expect(grade).toMatchObject({
      status: 'GRADED',
      relevance: 'PARTIAL',
      score: 6,
    });
  });

  it('an empty mismatch list changes nothing', () => {
    const grade = parseSpeakingContentGrade(
      JSON.stringify({
        mismatches: [],
        taskRelevance: 'ON_TASK',
        contentScore: 10,
        grammar: 'OK',
        comment: 'Bạn miêu tả bức tranh rất chính xác và đầy đủ.',
      }),
    );
    expect(grade).toMatchObject({ relevance: 'ON_TASK', score: 10 });
  });

  it('the request carries the task, the information and what was heard', () => {
    const request = buildSpeakingContentRequest(
      {
        taskType: 'RESPOND_USING_INFORMATION',
        targetText: 'What time does the workshop begin?',
        stimulus: {
          title: 'Seminar schedule',
          content: 'The workshop begins at 2:00.',
        },
      },
      'It begins at two.',
    );
    const body = JSON.parse(request.prompt) as Record<string, unknown>;
    expect(body.task).toBe('What time does the workshop begin?');
    expect(body.information).toEqual({
      title: 'Seminar schedule',
      content: 'The workshop begins at 2:00.',
    });
    expect(body.learnerTranscript).toBe('It begins at two.');
    expect(request.responseSchema.required).toEqual([
      'taskRelevance',
      'contentScore',
      'grammar',
      'comment',
    ]);
    expect(request.systemInstruction).toMatch(/CLEAR_ERRORS/);
    expect(request.systemInstruction).toMatch(/correctedSentence/);
  });

  // Owner 2026-12-07: "What time does the city tour start?" answered with
  // "The city to start at 5:00. In the evening." scored content 8.
  const tourTask = {
    taskType: 'RESPOND_TO_QUESTION',
    targetText: 'What time does the city tour start?',
  };
  const tourSpeech: PronunciationFeedback = {
    ...pronunciation,
    overallScore: 8.7,
    transcript: 'The city to start at 5:00. In the evening.',
  };
  const tourReply = (o: Record<string, unknown>) =>
    reply({
      taskRelevance: 'ON_TASK',
      contentScore: 8,
      comment:
        'Bạn đã trả lời đúng giờ khởi hành, cần sửa lại câu cho đúng ngữ pháp.',
      ...o,
    });

  it('a clearly broken sentence keeps content at 6 at most', async () => {
    const fb = await gradeFreeAnswerContent(
      tourReply({
        grammar: 'CLEAR_ERRORS',
        correctedSentence: 'The city tour starts at 5:00 in the evening.',
      }),
      tourTask,
      tourSpeech,
    );
    expect(fb.contentScore).toBe(6);
    expect(fb.overallScore).toBe(7.4);
    expect(fb.contentGrammar).toBe('CLEAR_ERRORS');
    expect(fb.feedback).toMatch(/nội dung tối đa 6 vì câu chính sai ngữ pháp/);
    expect(fb.correctedSentence).toBe(
      'The city tour starts at 5:00 in the evening.',
    );
  });

  it('a clear error already scored 5 is not changed and is not blamed on the cap', async () => {
    const fb = await gradeFreeAnswerContent(
      tourReply({ contentScore: 5, grammar: 'CLEAR_ERRORS' }),
      tourTask,
      tourSpeech,
    );
    expect(fb.contentScore).toBe(5);
    expect(fb.feedback).not.toMatch(/tối đa 6/);
  });

  it('a correct or slightly flawed sentence keeps its content score', async () => {
    for (const grammar of ['OK', 'MINOR_ERRORS']) {
      const fb = await gradeFreeAnswerContent(
        tourReply({ grammar }),
        tourTask,
        tourSpeech,
      );
      expect(fb.contentScore).toBe(8);
      expect(fb.contentGrammar).toBe(grammar);
      expect(fb.feedback).not.toMatch(/tối đa 6/);
    }
  });

  it('a missing or unknown grammar level does not cap and does not fail the grade', async () => {
    for (const extra of [{}, { grammar: 'WEIRD' }, { grammar: 5 }]) {
      const fb = await gradeFreeAnswerContent(
        tourReply(extra),
        tourTask,
        tourSpeech,
      );
      expect(fb.contentStatus).toBe('GRADED');
      expect(fb.contentScore).toBe(8);
      expect(fb.contentGrammar).toBeUndefined();
    }
  });

  it('an off-topic answer still scores 2 at most and totals 3 at most', async () => {
    const fb = await gradeFreeAnswerContent(
      tourReply({
        taskRelevance: 'OFF_TOPIC',
        contentScore: 9,
        grammar: 'CLEAR_ERRORS',
      }),
      tourTask,
      tourSpeech,
    );
    expect(fb.contentScore).toBe(2);
    expect(fb.overallScore).toBe(3);
    expect(fb.feedback).not.toMatch(/tối đa 6/);
  });

  it('an off-topic answer gets no corrected sentence (the model would invent an answer)', async () => {
    // Live probe 2026-12-07: "I like pizza." came back with "…starts at nine in the morning."
    const fb = await gradeFreeAnswerContent(
      tourReply({
        taskRelevance: 'OFF_TOPIC',
        contentScore: 1,
        grammar: 'OK',
        correctedSentence: 'The city tour starts at nine in the morning.',
      }),
      tourTask,
      { ...tourSpeech, transcript: 'I like pizza.' },
    );
    expect(fb.correctedSentence).toBeUndefined();
  });

  it('the corrected sentence is kept only when it is a real, different sentence', () => {
    const grade = (corrected: unknown) =>
      parseSpeakingContentGrade(
        JSON.stringify({
          taskRelevance: 'ON_TASK',
          contentScore: 8,
          grammar: 'OK',
          comment: 'Câu trả lời đúng yêu cầu của đề.',
          correctedSentence: corrected,
        }),
        'The city to start at 5:00. In the evening.',
      );
    const corrected = (value: unknown) => {
      const g = grade(value);
      return g.status === 'GRADED' ? g.correctedSentence : 'UNAVAILABLE';
    };
    expect(corrected('  The city tour starts at 5:00 in the evening.  ')).toBe(
      'The city tour starts at 5:00 in the evening.',
    );
    // The same words as heard, only punctuation or case differ.
    expect(
      corrected('the city to start at 5:00 in the evening'),
    ).toBeUndefined();
    expect(corrected('')).toBeUndefined();
    expect(corrected(undefined)).toBeUndefined();
    expect(corrected(42)).toBeUndefined();
    expect(corrected('12345 !!!')).toBeUndefined();
    expect(corrected('word '.repeat(80))).toBeUndefined();
    // A bad correction never turns a valid grade into UNAVAILABLE.
    expect(grade('').status).toBe('GRADED');
  });

  it('combines with a cap under content 3', () => {
    expect(combineSpeakingScores(9, 2)).toBe(3);
    expect(combineSpeakingScores(2, 2)).toBe(2);
    expect(combineSpeakingScores(6.9, 3)).toBe(5);
  });
});

// Owner 2026-12-18: the feedback did not say what was wrong, and made mistakes up.
describe('mistakes of a free answer', () => {
  const said = 'The city to start at 5:00 in the evening.';
  const graded = (errors: unknown, extra: Record<string, unknown> = {}) =>
    parseSpeakingContentGrade(
      JSON.stringify({
        taskRelevance: 'ON_TASK',
        contentScore: 6,
        grammar: 'CLEAR_ERRORS',
        comment: 'Bạn đã nói đúng giờ, câu còn thiếu động từ chính.',
        errors,
        ...extra,
      }),
      said,
    );
  const real = {
    original: 'city to start',
    corrected: 'city tour starts',
    explanation: 'Câu thiếu động từ chia ở hiện tại.',
  };

  it('keeps only mistakes quoted from what the learner said', () => {
    const grade = graded([
      real,
      {
        original: 'on five',
        corrected: 'at five',
        explanation: 'Người học không hề nói đoạn này.',
      },
      {
        original: 'the city',
        corrected: 'The city.',
        explanation: 'Viết hoa.',
      },
      { original: 'in the evening', corrected: 'at night', explanation: 'no' },
    ]);
    expect(grade).toMatchObject({ errors: [real] });
    expect((grade as { errors: unknown[] }).errors).toHaveLength(1);
  });

  it('does not match part of a word, and keeps at most three', () => {
    expect(
      graded([
        { original: 'art', corrected: 'arts', explanation: 'Thiếu số nhiều.' },
      ]),
    ).not.toHaveProperty('errors');
    const many = ['city', 'start', 'evening', 'the'].map((original) => ({
      original,
      corrected: `${original}x`,
      explanation: 'Sai dạng của từ.',
    }));
    expect((graded(many) as { errors: unknown[] }).errors).toHaveLength(3);
  });

  it('an off-topic answer lists none', () => {
    expect(graded([real], { taskRelevance: 'OFF_TOPIC' })).not.toHaveProperty(
      'errors',
    );
  });

  it('reaches the learner, and the filler praise does not', async () => {
    const fb = await gradeFreeAnswerContent(
      reply({
        taskRelevance: 'ON_TASK',
        contentScore: 8,
        comment: 'Bạn đã nói đúng giờ, có thể thêm nơi tập trung.',
        errors: [real],
      }),
      task,
      {
        ...pronunciation,
        transcript: said,
        suggestions: [
          'Phát âm và độ trôi chảy tốt. Thử trả lời dài hơn với một lý do và một ví dụ.',
          'Từ cần luyện thêm: "city" (50%).',
        ],
      },
    );
    expect(fb.contentErrors).toEqual([real]);
    expect(fb.suggestions).toEqual(['Từ cần luyện thêm: "city" (50%).']);
  });

  it('the model is asked for them', () => {
    const request = buildSpeakingContentRequest(task, said);
    expect(request.responseSchema.properties).toHaveProperty('errors');
    expect(request.systemInstruction).toMatch(/errors/);
  });
});
