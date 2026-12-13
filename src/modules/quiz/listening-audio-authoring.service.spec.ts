import {
  ListeningAudioAuthoringService,
  buildListeningSsml,
  escapeXml,
  resolveListeningVoice,
  resolveDeliveryStyle,
  resolveDeliveryRate,
  renderEmphasizedText,
  renderTextWithEndBookmark,
  sha256,
  stableJson,
  validateTimeline,
} from './listening-audio-authoring.service';
import { parseEncodedMp3DurationMs } from './listening-media-metadata';
import {
  normalizeDialogueSegments,
  withSpeakerTurnIds,
} from './listening-dialogue.contract';

describe('ListeningAudioAuthoring primitives', () => {
  it('escapes admin text before it reaches SSML', () => {
    expect(escapeXml(`A & <B> "C"`)).toBe('A &amp; &lt;B&gt; &quot;C&quot;');
  });

  it('serializes object keys deterministically for synthesis hashes', () => {
    expect(stableJson({ z: 1, a: { b: 2, a: 1 } })).toBe(
      '{"a":{"a":1,"b":2},"z":1}',
    );
    expect(sha256(stableJson({ a: 1 }))).toBe(sha256(stableJson({ a: 1 })));
    expect(sha256(stableJson({ a: 1 }))).not.toBe(sha256(stableJson({ a: 2 })));
  });

  it('accepts a monotonic authoritative timeline', () => {
    expect(() =>
      validateTimeline(
        [
          { turnId: 't1', startMs: 0, endMs: 900 },
          { turnId: 't2', startMs: 1100, endMs: 2100 },
        ],
        2200,
        ['t1', 't2'],
      ),
    ).not.toThrow();
  });

  it('rejects empty encoded media instead of inventing a duration', async () => {
    await expect(parseEncodedMp3DurationMs(Buffer.alloc(0))).rejects.toThrow(
      'Encoded audio is empty',
    );
  });

  it('rejects missing, reversed, or out-of-range timeline turns', () => {
    expect(() =>
      validateTimeline([{ turnId: 't1', startMs: 500, endMs: 400 }], 1000, [
        't1',
      ]),
    ).toThrow();
    expect(() =>
      validateTimeline([{ turnId: 't1', startMs: 0, endMs: 1200 }], 1000, [
        't1',
      ]),
    ).toThrow();
    expect(() =>
      validateTimeline([{ turnId: 'wrong', startMs: 0, endMs: 100 }], 1000, [
        't1',
      ]),
    ).toThrow();
    expect(() =>
      validateTimeline(
        [
          { turnId: 't1', startMs: 0, endMs: 100 },
          { turnId: 't1', startMs: 100, endMs: 200 },
        ],
        300,
        ['t1', 't2'],
      ),
    ).toThrow();
  });

  // Regression: the recovery materializer chose voices by the order speakers
  // were encountered inside one synthesis call. Dictation questions hold a
  // single turn, so every speaker landed in slot 0 - the male voice - and Mia,
  // Maya and Nora were all rendered male (measured 119-156 Hz median F0 against
  // 185-196 Hz after the repair). Voice must depend on the speaker alone, never
  // on position, so a lone first turn by a female speaker stays female.
  it.each([
    ['mia', 'UK', 'en-gb-female-01'],
    ['leo', 'UK', 'en-gb-male-01'],
    ['maya', 'US', 'en-us-female-01'],
    ['ben', 'US', 'en-us-male-01'],
    ['nora', 'US', 'en-us-female-01'],
    ['dan', 'US', 'en-us-male-01'],
  ])(
    'resolves %s (%s) by speaker identity even as the only turn',
    (speaker, accent, expectedVoiceKey) => {
      // No fallback slot: this is the single-turn dictation shape.
      expect(
        resolveListeningVoice(speaker, accent as 'US' | 'UK').voiceKey,
      ).toBe(expectedVoiceKey);
      // A named speaker must be recognised outright, not fall through to the
      // positional tie-breaker, which is reserved for unnamed turns.
      expect(
        resolveListeningVoice(speaker.toUpperCase(), accent as 'US' | 'UK')
          .voiceKey,
      ).toBe(expectedVoiceKey);
    },
  );

  it('keeps the two dictation speakers of a quiz acoustically distinct', () => {
    for (const [a, b, accent] of [
      ['mia', 'leo', 'UK'],
      ['maya', 'ben', 'US'],
      ['nora', 'dan', 'US'],
    ] as Array<[string, string, 'US' | 'UK']>) {
      expect(resolveListeningVoice(a, accent).providerVoice).not.toBe(
        resolveListeningVoice(b, accent).providerVoice,
      );
    }
  });

  it.each([
    ['male-02', 'US', 'en-us-male-02', 'en-US-DavisNeural'],
    ['male-03', 'US', 'en-us-male-03', 'en-US-TonyNeural'],
    ['female-02', 'US', 'en-us-female-02', 'en-US-AriaNeural'],
    ['female-03', 'US', 'en-us-female-03', 'en-US-MichelleNeural'],
    ['male-02', 'UK', 'en-gb-male-02', 'en-GB-ThomasNeural'],
    ['male-03', 'UK', 'en-gb-male-03', 'en-GB-OliverNeural'],
    ['female-02', 'UK', 'en-gb-female-02', 'en-GB-LibbyNeural'],
    ['female-03', 'UK', 'en-gb-female-03', 'en-GB-HollieNeural'],
  ])('resolves %s (%s) to its own voice', (requested, accent, key, voice) => {
    expect(
      resolveListeningVoice('Alex', accent as 'US' | 'UK', requested),
    ).toEqual({ voiceKey: key, providerVoice: voice });
  });

  it('maps explicit participant roles to distinct provider voices', () => {
    expect(resolveListeningVoice('maya', 'US', 'female-01')).toEqual({
      voiceKey: 'en-us-female-01',
      providerVoice: 'en-US-JennyNeural',
    });
    expect(resolveListeningVoice('ben', 'US', 'male-01')).toEqual({
      voiceKey: 'en-us-male-01',
      providerVoice: 'en-US-GuyNeural',
    });
    expect(resolveListeningVoice('Khách hàng', 'US')).toEqual({
      voiceKey: 'en-us-female-01',
      providerVoice: 'en-US-JennyNeural',
    });
    expect(resolveListeningVoice('Nhân viên hỗ trợ', 'US')).toEqual({
      voiceKey: 'en-us-male-01',
      providerVoice: 'en-US-GuyNeural',
    });
    expect(resolveListeningVoice('speaker-a', 'US', undefined, 0)).toEqual({
      voiceKey: 'en-us-female-01',
      providerVoice: 'en-US-JennyNeural',
    });
    expect(resolveListeningVoice('speaker-b', 'US', undefined, 1)).toEqual({
      voiceKey: 'en-us-male-01',
      providerVoice: 'en-US-GuyNeural',
    });
  });

  it('builds multi-voice SSML in turn order and voice changes affect the hash', () => {
    const base = {
      schemaVersion: 'listening-audio.v1',
      quizId: 24,
      locale: 'en-US',
      accent: 'US',
      outputFormat: 'audio-16khz-128kbitrate-mono-mp3',
      voiceRegistryVersion: 'test',
      ssmlPolicyVersion: 'safe-ssml.v1',
      turns: [
        {
          turnId: 'turn-001',
          speakerId: 'maya',
          text: 'Hello',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 260,
          voiceKey: 'en-us-female-01',
          providerVoice: 'en-US-JennyNeural',
        },
        {
          turnId: 'turn-002',
          speakerId: 'ben',
          text: 'Hi',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 260,
          voiceKey: 'en-us-male-01',
          providerVoice: 'en-US-GuyNeural',
        },
        {
          turnId: 'turn-003',
          speakerId: 'maya',
          text: 'Goodbye',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 260,
          voiceKey: 'en-us-female-01',
          providerVoice: 'en-US-JennyNeural',
        },
      ],
    };
    const ssml = buildListeningSsml(base);
    expect(ssml.indexOf('en-US-JennyNeural')).toBeLessThan(
      ssml.indexOf('en-US-GuyNeural'),
    );
    expect(ssml).toContain('<bookmark mark="turn-002:start"/>');
    expect(sha256(stableJson(base))).not.toBe(
      sha256(
        stableJson({
          ...base,
          turns: base.turns.map((turn, index) =>
            index === 1
              ? { ...turn, providerVoice: 'en-US-JennyNeural' }
              : turn,
          ),
        }),
      ),
    );
  });

  it('keeps speaker turns separate from dictation chunks', () => {
    const chunks = withSpeakerTurnIds(
      normalizeDialogueSegments([
        { speakerId: 'maya', speaker: 'Maya', text: 'I have two points.' },
        { speakerId: 'maya', speaker: 'Maya', text: 'First, the timing.' },
        { speakerId: 'ben', speaker: 'Ben', text: 'I agree.' },
      ]),
    );
    expect(chunks[0].speakerTurnId).toBe(chunks[1].speakerTurnId);
    expect(chunks[0].speakerTurnId).not.toBe(chunks[2].speakerTurnId);
  });

  it('keeps consecutive chunks inside one provider voice block', () => {
    const payload = {
      schemaVersion: 'listening-audio.v2',
      quizId: 23,
      locale: 'en-US',
      accent: 'US',
      outputFormat: 'audio-16khz-128kbitrate-mono-mp3',
      voiceRegistryVersion: 'test',
      ssmlPolicyVersion: 'safe-ssml.v2',
      turns: [
        {
          turnId: 'chunk-001',
          speakerTurnId: 'speaker-turn-001',
          speakerId: 'maya',
          text: 'I have two points.',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 220,
          voiceKey: 'en-us-female-01',
          providerVoice: 'en-US-JennyNeural',
        },
        {
          turnId: 'chunk-002',
          speakerTurnId: 'speaker-turn-001',
          speakerId: 'maya',
          text: 'First, the timing.',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 220,
          voiceKey: 'en-us-female-01',
          providerVoice: 'en-US-JennyNeural',
        },
        {
          turnId: 'chunk-003',
          speakerTurnId: 'speaker-turn-002',
          speakerId: 'ben',
          text: 'I agree.',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 220,
          voiceKey: 'en-us-male-01',
          providerVoice: 'en-US-GuyNeural',
        },
      ],
    };
    const ssml = buildListeningSsml(payload);
    expect((ssml.match(/<voice /g) ?? []).length).toBe(2);
    expect(ssml).toContain('<bookmark mark="chunk-002:start"/>');
  });

  it('maps domain delivery metadata to conservative deterministic prosody', () => {
    expect(resolveDeliveryRate('0%', 'URGENT')).toBe('+4%');
    expect(resolveDeliveryRate('0%', 'CALM')).toBe('-4%');
    expect(resolveDeliveryRate('0%', 'FRIENDLY_UPBEAT')).toBe('+3%');
    expect(resolveDeliveryRate('0%', 'THOUGHTFUL')).toBe('-3%');
    expect(resolveDeliveryRate('-2%', 'URGENT')).toBe('-2%');
  });

  it('emits only capability-safe expressive styles and restrained styledegree', () => {
    expect(resolveDeliveryStyle('en-US-JennyNeural', 'CONVERSATIONAL')).toEqual(
      {
        style: 'chat',
        styleDegree: 0.9,
      },
    );
    expect(resolveDeliveryStyle('en-US-GuyNeural', 'CONVERSATIONAL')).toEqual({
      style: 'friendly',
      styleDegree: 0.9,
    });
    expect(resolveDeliveryStyle('en-US-GuyNeural', 'FRIENDLY_UPBEAT')).toEqual({
      style: 'cheerful',
      styleDegree: 0.85,
    });
    expect(resolveDeliveryStyle('en-GB-SoniaNeural', 'CONVERSATIONAL')).toEqual(
      {},
    );
  });

  it('renders express-as for a turn without exposing unsupported styles', () => {
    const payload = {
      schemaVersion: 'listening-audio.v2',
      quizId: 23,
      locale: 'en-US',
      accent: 'US',
      outputFormat: 'audio-16khz-128kbitrate-mono-mp3',
      voiceRegistryVersion: 'test',
      ssmlPolicyVersion: 'safe-ssml.v2',
      turns: [
        {
          turnId: 'chunk-001',
          speakerTurnId: 'speaker-turn-001',
          speakerId: 'maya',
          text: 'Hello there.',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 220,
          delivery: 'CONVERSATIONAL',
          voiceKey: 'en-us-female-01',
          providerVoice: 'en-US-JennyNeural',
        },
        {
          turnId: 'chunk-002',
          speakerTurnId: 'speaker-turn-002',
          speakerId: 'ben',
          text: 'I agree.',
          tone: 'NEUTRAL',
          rate: '0%',
          pauseMs: 220,
          delivery: 'CONVERSATIONAL',
          voiceKey: 'en-us-male-01',
          providerVoice: 'en-US-GuyNeural',
        },
      ],
    };
    const ssml = buildListeningSsml(payload);
    expect(ssml).toContain('style="chat" styledegree="0.9"');
    expect(ssml).toContain('style="friendly" styledegree="0.9"');
    expect(ssml).toContain('xmlns:mstts="https://www.w3.org/2001/mstts"');
  });

  it('allows word emphasis only for verified Guy voice and keeps Jenny plain', () => {
    const emphasis = [{ token: 'north', level: 'moderate' as const }];
    expect(
      renderEmphasizedText('The north entrance.', emphasis, 'en-US-GuyNeural'),
    ).toContain('<emphasis level="moderate">north</emphasis>');
    expect(
      renderEmphasizedText(
        'The north entrance.',
        emphasis,
        'en-US-JennyNeural',
      ),
    ).toBe('The north entrance.');
  });

  it('places end bookmarks before terminal punctuation for multi-voice reliability', () => {
    expect(
      renderTextWithEndBookmark(
        'Hello there.',
        undefined,
        'en-US-JennyNeural',
        'chunk-001:end',
      ),
    ).toBe('Hello there<bookmark mark="chunk-001:end"/>.');
  });
});

describe('ListeningAudioAuthoringService.generatePreview', () => {
  const quizWith = (speakers: Array<[string, string?]>) => ({
    id: 58,
    type: 'LISTENING_PRACTICE',
    questions: [
      {
        id: 1,
        order: 0,
        content: {
          transcriptSegments: speakers.map(([speaker, voiceKey], i) => ({
            speaker,
            text: `Line ${i + 1}.`,
            ...(voiceKey ? { voiceKey } : {}),
          })),
        },
      },
    ],
  });
  const service = (quiz: unknown) => {
    const upload = { isPrivateStorageConfigured: jest.fn() };
    const prisma = {
      quiz: { findUnique: jest.fn().mockResolvedValue(quiz) },
    };
    return {
      upload,
      svc: new ListeningAudioAuthoringService(prisma as never, upload as never),
    };
  };

  it('refuses two speakers on one voice before any synthesis', async () => {
    // Only an explicit choice can still put two speakers on one voice.
    const { svc, upload } = service(
      quizWith([
        ['Mark', 'male-01'],
        ['Sarah', 'male-01'],
      ]),
    );
    await expect(svc.generatePreview(58, 1)).rejects.toThrow(
      'giọng đọc khác nhau',
    );
    expect(upload.isPrivateStorageConfigured).not.toHaveBeenCalled();
  });

  it('gives "Mark" and "Sarah" two voices (owner 2026-11-25)', async () => {
    // Before: Sarah was unlisted and the second slot made her male too.
    const { svc } = service({
      ...quizWith([['Mark'], ['Sarah']]),
      bilingualContent: { mode: 'DIALOGUE' },
    });
    await expect(svc.validateContent(58)).resolves.toMatchObject({
      speakers: ['Mark', 'Sarah'],
    });
  });

  it('a dictation quiz may be read by one voice', async () => {
    const { svc } = service({
      ...quizWith([['Narrator'], ['Narrator']]),
      bilingualContent: { mode: 'DICTATION' },
    });
    await expect(svc.validateContent(58)).resolves.toMatchObject({
      speakers: ['Narrator'],
    });
  });

  it('a dialogue quiz still needs two speakers', async () => {
    const { svc } = service({
      ...quizWith([['Narrator'], ['Narrator']]),
      bilingualContent: { mode: 'DIALOGUE' },
    });
    await expect(svc.validateContent(58)).rejects.toThrow('hai người nói');
  });

  // Quizzes 47–58 and a hand-made "Hội thoại" copy one conversation into
  // every question: the recording reads it once, not once per question.
  describe('one conversation in every question', () => {
    const conversation = [
      {
        speaker: 'Khách hàng',
        text: 'Good morning. Can I have a latte, please?',
        translation: 'Chào buổi sáng. Cho tôi một ly latte.',
        voiceKey: 'en-us-female-01',
      },
      {
        speaker: 'Nhân viên',
        text: 'Sure. Hot or iced?',
        voiceKey: 'en-us-male-01',
      },
      {
        speaker: 'Khách hàng',
        text: 'Iced, please.',
        voiceKey: 'en-us-female-01',
      },
    ];
    const question = (id: number, type = 'MULTIPLE_CHOICE') => ({
      id,
      order: id,
      type,
      content: {
        options: ['a', 'b', 'c', 'd'],
        correctIndex: 0,
        transcriptSegments: conversation,
      },
    });
    const dialogue = (questions: unknown[]) =>
      service({
        id: 58,
        type: 'LISTENING_PRACTICE',
        bilingualContent: { mode: 'DIALOGUE' },
        questions,
      }).svc.validateContent(58);

    it('gives the same recording for one question or five', async () => {
      const one = await dialogue([question(1)]);
      const five = await dialogue([1, 2, 3, 4, 5].map((id) => question(id)));
      expect(five.turns).toBe(conversation.length);
      expect(five.synthesisHash).toBe(one.synthesisHash);
    });

    it('reads a legacy holder and its question copies once', async () => {
      const withHolder = await dialogue([
        question(0, 'DIALOGUE'),
        question(1),
        question(2),
      ]);
      expect(withHolder.turns).toBe(conversation.length);
      expect(withHolder.synthesisHash).toBe(
        (await dialogue([question(1)])).synthesisHash,
      );
    });
  });

  it('an explicit voiceKey per speaker resolves the clash', async () => {
    const { svc } = service(
      quizWith([
        ['Mark', 'en-us-male-01'],
        ['Sarah', 'en-us-female-01'],
      ]),
    );
    await expect(svc.validateContent(58)).resolves.toMatchObject({
      speakers: ['Mark', 'Sarah'],
    });
  });
});

// Regression (quizzes 47 and 53, 2026-12-13): a change to the default voice
// rule made approved recordings "stale" for learners, although not one word of
// the script had changed. Learners keep the approved recording while the script
// matches; the admin still sees it as outdated and may record it again.
describe('published listening audio after a voice rule change', () => {
  const line = (speaker: string, text: string) => ({ speaker, text });
  const quiz = (text: string) => ({
    id: 47,
    type: 'LISTENING_PRACTICE',
    isPremiumContent: false,
    bilingualContent: { mode: 'DIALOGUE' },
    questions: [
      {
        id: 1,
        order: 0,
        content: {
          transcriptSegments: [
            line('Mark', text),
            line('Sarah', 'Fine, thanks.'),
          ],
        },
      },
    ],
  });
  const setup = async (storedText: string) => {
    const hashes = await new ListeningAudioAuthoringService(
      {
        quiz: { findUnique: jest.fn().mockResolvedValue(quiz(storedText)) },
      } as never,
      {} as never,
    ).validateContent(47);
    const artifact = {
      id: 9,
      quizId: 47,
      version: 1,
      status: 'PUBLISHED',
      r2Key: 'catalog/listening/practice/quiz-47/audio/v1/full.mp3',
      r2Url: 'https://media.example/full.mp3',
      contentHash: hashes.contentHash,
      synthesisHash: 'rendered-with-the-earlier-voices',
    };
    const prisma = {
      quiz: { findUnique: jest.fn().mockResolvedValue(quiz('How are you?')) },
      listeningAudioArtifact: {
        findFirst: jest.fn().mockResolvedValue(artifact),
        findMany: jest.fn().mockResolvedValue([artifact]),
      },
    };
    return new ListeningAudioAuthoringService(
      prisma as never,
      {
        getPublicAssetUrl: (key: string) => 'https://media.example/' + key,
      } as never,
    );
  };

  it('still plays when only the voices would differ', async () => {
    const svc = await setup('How are you?');
    await expect(svc.getCurrentPublishedArtifact(47)).resolves.toMatchObject({
      id: 9,
    });
    await expect(svc.getPublishedAudioUrl(47, {})).resolves.toMatchObject({
      artifact: { id: 9 },
    });
  });

  it('is stale once the script changes', async () => {
    const svc = await setup('How were you?');
    await expect(svc.getCurrentPublishedArtifact(47)).resolves.toBeNull();
    await expect(svc.getPublishedAudioUrl(47, {})).rejects.toThrow('đã cũ');
  });

  it('is shown to the admin as outdated', async () => {
    const svc = await setup('How are you?');
    await expect(svc.listArtifacts(47)).resolves.toMatchObject([
      { id: 9, isStale: true },
    ]);
  });
});
