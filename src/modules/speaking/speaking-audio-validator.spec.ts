import { BadRequestException } from '@nestjs/common';
import {
  validateSpeakingAudio,
  createWavBuffer,
} from './speaking-audio-validator';

describe('SpeakingAudioValidator - Byte-Level WAV Validation', () => {
  it('rejects empty file', () => {
    expect(() => validateSpeakingAudio(Buffer.alloc(0))).toThrow(
      BadRequestException,
    );
    expect(() => validateSpeakingAudio(Buffer.alloc(0))).toThrow(
      'Tệp âm thanh trống.',
    );
  });

  it('rejects oversized file (> 10MB)', () => {
    const hugeBuffer = Buffer.alloc(10 * 1024 * 1024 + 1);
    expect(() => validateSpeakingAudio(hugeBuffer)).toThrow(
      'Tệp âm thanh vượt quá giới hạn',
    );
  });

  it('rejects file smaller than minimum WAV header (< 44 bytes)', () => {
    const tinyBuffer = Buffer.from('RIFF1234WAVEfmt ');
    expect(() => validateSpeakingAudio(tinyBuffer)).toThrow(
      'thiếu phần đầu WAV',
    );
  });

  it('rejects invalid declared MIME type', () => {
    const validWav = createWavBuffer({ durationSeconds: 1 });
    expect(() => validateSpeakingAudio(validWav, 'audio/mp3')).toThrow(
      'không được hỗ trợ',
    );
  });

  it('rejects invalid magic bytes (not RIFF/WAVE)', () => {
    const fakeBuffer = Buffer.alloc(100);
    fakeBuffer.write('FAKE', 0);
    fakeBuffer.write('WAVE', 8);
    expect(() => validateSpeakingAudio(fakeBuffer)).toThrow(
      'không đúng định dạng WAV',
    );
  });

  it('rejects non-PCM format (e.g. IEEE Float format = 3)', () => {
    const wav = createWavBuffer({ durationSeconds: 1 });
    wav.writeUInt16LE(3, 20); // Format tag 3
    expect(() => validateSpeakingAudio(wav)).toThrow(
      'Âm thanh phải là PCM tuyến tính',
    );
  });

  it('rejects non-mono audio (stereo 2 channels)', () => {
    const stereoWav = createWavBuffer({ channels: 2, durationSeconds: 1 });
    expect(() => validateSpeakingAudio(stereoWav)).toThrow(
      'Âm thanh phải là mono (1 kênh)',
    );
  });

  it('rejects non-16 kHz audio (e.g. 44100 Hz)', () => {
    const highRateWav = createWavBuffer({
      sampleRate: 44100,
      durationSeconds: 1,
    });
    expect(() => validateSpeakingAudio(highRateWav)).toThrow(
      'Tần số lấy mẫu phải đúng 16000 Hz',
    );
  });

  it('rejects non-16-bit depth (e.g. 8-bit)', () => {
    const eightBitWav = createWavBuffer({
      bitsPerSample: 8,
      durationSeconds: 1,
    });
    expect(() => validateSpeakingAudio(eightBitWav)).toThrow(
      'Độ sâu bit phải là PCM 16-bit',
    );
  });

  it('rejects audio longer than 45 seconds', () => {
    const longWav = createWavBuffer({ durationSeconds: 46 });
    expect(() => validateSpeakingAudio(longWav)).toThrow(
      'vượt mức tối đa 45 giây',
    );
  });

  it('rejects audio shorter than 300ms', () => {
    const shortWav = createWavBuffer({ durationSeconds: 0.1 });
    expect(() => validateSpeakingAudio(shortWav)).toThrow('Âm thanh quá ngắn');
  });

  it('accepts valid silent audio so it can be recorded as a NO_SPEECH attempt', () => {
    const silentWav = createWavBuffer({ durationSeconds: 1, silent: true });
    const result = validateSpeakingAudio(silentWav);
    expect(result.isValid).toBe(true);
    expect(result.quality.isSilent).toBe(true);
  });

  it('accepts valid 16kHz mono 16-bit PCM WAV and extracts quality metrics', () => {
    const validWav = createWavBuffer({
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      durationSeconds: 2,
      amplitude: 0.6,
    });

    const result = validateSpeakingAudio(validWav, 'audio/wav');
    expect(result.isValid).toBe(true);
    expect(result.durationMs).toBe(2000);
    expect(result.audioMimeType).toBe('audio/wav');
    expect(result.quality.sampleRate).toBe(16000);
    expect(result.quality.channels).toBe(1);
    expect(result.quality.bitsPerSample).toBe(16);
    expect(result.quality.isSilent).toBe(false);
    expect(result.quality.rmsDb).toBeGreaterThan(-60);
  });

  describe('speech and noise level (20 ms frames)', () => {
    /** One second of mono 16 kHz audio: `level(t)` gives the sample in [-1, 1]. */
    const wavFrom = (seconds: number, level: (t: number) => number): Buffer => {
      const wav = createWavBuffer({ durationSeconds: seconds, silent: true });
      const samples = Math.floor(16000 * seconds);
      for (let i = 0; i < samples; i++) {
        const v = Math.round(level(i / 16000) * 32767);
        wav.writeInt16LE(Math.max(-32768, Math.min(32767, v)), 44 + i * 2);
      }
      return wav;
    };
    const tone = (t: number, amplitude: number) =>
      Math.sin(2 * Math.PI * 220 * t) * amplitude;

    it('separates the voice from the noise floor when there are pauses', () => {
      // Half voice at -23 dBFS, half a faint hiss at about -60 dBFS.
      const wav = wavFrom(2, (t) => tone(t, t < 1 ? 0.1 : 0.0014));
      const { quality } = validateSpeakingAudio(wav, 'audio/wav');
      expect(quality.speechDb).toBeGreaterThan(-28);
      expect(quality.speechDb).toBeLessThan(-18);
      expect(quality.noiseDb).toBeLessThan(-55);
      expect(quality.snrDb).toBeGreaterThan(30);
    });

    it('reports a high noise floor when background noise never stops', () => {
      // Constant hum at about -30 dBFS with no pause.
      const wav = wavFrom(2, (t) => tone(t, 0.045));
      const { quality } = validateSpeakingAudio(wav, 'audio/wav');
      expect(quality.noiseDb).toBeGreaterThan(-36);
      expect(quality.snrDb).toBeLessThan(3);
    });

    it('reports a very low speech level for a whisper', () => {
      const wav = wavFrom(2, (t) => tone(t, 0.006));
      const { quality } = validateSpeakingAudio(wav, 'audio/wav');
      expect(quality.speechDb).toBeLessThan(-46);
      expect(quality.isSilent).toBe(false);
    });

    it('keeps isSilent as before for a flat line', () => {
      const wav = createWavBuffer({ durationSeconds: 1, silent: true });
      const { quality } = validateSpeakingAudio(wav, 'audio/wav');
      expect(quality.isSilent).toBe(true);
      expect(quality.speechDb).toBe(-100);
    });
  });
});
