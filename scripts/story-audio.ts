/**
 * Makes the spoken lines of the detective game (Thám Tử Bánh Mì) as mp3 files,
 * one per line, each speaker in their own Azure neural voice. The files go to
 * the frontend's public/story/<case>/<line>.mp3; the game falls back to the
 * browser voice for any line without one.
 *
 * Without --live it only lists what would be made and the character count
 * (no provider call, no key needed). With --live it calls Azure Speech, which
 * costs a little (a case is about 6,000 characters) and needs the owner's
 * approval and AZURE_SPEECH_KEY / AZURE_SPEECH_REGION in .env. Lines whose file
 * exists are skipped unless --force is given. Never prints the key.
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/story-audio.ts                 (dry run)
 *   npx ts-node --transpile-only scripts/story-audio.ts --live [--case case-01] [--force] [--out <dir>]
 */
import { config } from 'dotenv';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as SpeechSDK from 'microsoft-cognitiveservices-speech-sdk';

import { LISTENING_VOICE_REGISTRY } from '../src/modules/quiz/listening-audio-authoring.service';
import { CASES } from '../src/modules/story/cases';
import type {
  SpeakerId,
  StoryCase,
  StoryLine,
} from '../src/modules/story/story.types';

config();

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const live = process.argv.includes('--live');
const force = process.argv.includes('--force');
const onlyCase = arg('--case');
const outRoot = resolve(
  arg('--out') ??
    join(
      __dirname,
      '..',
      '..',
      'kltn-breadtrans-frontend-junior',
      'public',
      'story',
    ),
);

/** Who speaks in which voice (all from the verified registry). */
const VOICE: Record<SpeakerId, keyof typeof LISTENING_VOICE_REGISTRY> = {
  hana: 'en-us-female-02',
  ben: 'en-us-male-01',
  cora: 'en-us-female-01',
  victor: 'en-us-male-02',
  narrator: 'en-gb-male-01',
};
const RATE: Record<SpeakerId, string> = {
  hana: '-12%',
  ben: '-5%',
  cora: '-5%',
  victor: '-15%',
  narrator: '-8%',
};

function allLines(c: StoryCase): StoryLine[] {
  const lines: StoryLine[] = [];
  for (const s of c.steps) {
    lines.push(...s.lines);
    for (const q of s.questions) {
      if (q.reply) lines.push(q.reply);
      lines.push(...Object.values(q.wrongReplies ?? {}));
    }
  }
  lines.push(...c.rapportBonus.map((r) => r.line));
  const seen = new Set<string>();
  return lines.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function ssml(line: StoryLine): string {
  const voice = LISTENING_VOICE_REGISTRY[VOICE[line.speaker]].providerVoice;
  return `<speak version="1.0" xml:lang="en-US" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="${voice}"><prosody rate="${RATE[line.speaker]}">${esc(line.text)}</prosody></voice></speak>`;
}

function synth(line: StoryLine): Promise<Buffer> {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region)
    throw new Error('AZURE_SPEECH_KEY / AZURE_SPEECH_REGION are not set.');
  return new Promise((res, rej) => {
    const cfg = SpeechSDK.SpeechConfig.fromSubscription(key, region);
    cfg.speechSynthesisOutputFormat =
      SpeechSDK.SpeechSynthesisOutputFormat.Audio16Khz128KBitRateMonoMp3;
    const synthesizer = new SpeechSDK.SpeechSynthesizer(cfg, undefined);
    synthesizer.speakSsmlAsync(
      ssml(line),
      (r) => {
        synthesizer.close();
        if (r.reason === SpeechSDK.ResultReason.SynthesizingAudioCompleted)
          res(Buffer.from(r.audioData));
        else
          rej(
            new Error(
              `synthesis ended with reason ${r.reason}: ${r.errorDetails ?? ''}`,
            ),
          );
      },
      (e) => {
        synthesizer.close();
        rej(new Error(String(e)));
      },
    );
  });
}

async function main() {
  let chars = 0;
  let made = 0;
  let skipped = 0;
  for (const c of CASES.filter((x) => !onlyCase || x.id === onlyCase)) {
    const dir = join(outRoot, c.id);
    const lines = allLines(c);
    const todo = lines.filter(
      (l) => force || !existsSync(join(dir, `${l.id}.mp3`)),
    );
    skipped += lines.length - todo.length;
    chars += todo.reduce((n, l) => n + l.text.length, 0);
    console.log(
      `${c.id}: ${lines.length} lines, ${todo.length} to make, ${todo.reduce((n, l) => n + l.text.length, 0)} characters -> ${dir}`,
    );
    if (!live) continue;
    mkdirSync(dir, { recursive: true });
    for (const l of todo) {
      writeFileSync(join(dir, `${l.id}.mp3`), await synth(l));
      made += 1;
      console.log(`  made ${l.id} (${l.speaker})`);
    }
  }
  console.log(
    live
      ? `done: ${made} made, ${skipped} skipped`
      : `dry run: ${chars} characters would be sent; pass --live to make them`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
