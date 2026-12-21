import { BadRequestException } from '@nestjs/common';

export interface AudioQualityMetrics {
  durationMs: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  rmsDb: number;
  peakDb: number;
  clippingRatio: number;
  isSilent: boolean;
  /**
   * Level of the voice (90th percentile of 20 ms frames) and of the quietest
   * frames (10th percentile), in dBFS. The client turns these into "too quiet"
   * or "noisy room" notes; rows saved before 2026-12-21 do not have them.
   */
  speechDb: number;
  noiseDb: number;
  snrDb: number;
}

/** 20 ms at 16 kHz. */
const LEVEL_FRAME_SAMPLES = 320;

function frameDb(sumSquare: number, count: number): number {
  const rms = Math.sqrt(sumSquare / (count || 1));
  return rms > 1e-7 ? 20 * Math.log10(rms) : -100;
}

/** Frame levels in dBFS, for the pure level summary below. */
function frameLevels(buffer: Buffer, offset: number, sampleCount: number) {
  const levels: number[] = [];
  for (let start = 0; start < sampleCount; start += LEVEL_FRAME_SAMPLES) {
    const end = Math.min(start + LEVEL_FRAME_SAMPLES, sampleCount);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const v = buffer.readInt16LE(offset + i * 2) / 32768.0;
      sum += v * v;
    }
    levels.push(frameDb(sum, end - start));
  }
  return levels;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return -100;
  const index = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[index];
}

export interface AudioValidationResult {
  isValid: boolean;
  durationMs: number;
  audioMimeType: string;
  quality: AudioQualityMetrics;
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10MB
/** Default when the caller gives no task limit (ordinary practice). */
const MAX_DURATION_MS = 45 * 1000;
const MIN_DURATION_MS = 300; // 300ms minimum to prevent empty taps

/**
 * Validates audio bytes strictly according to Phase 3.3 rules:
 * - Non-empty payload, max 10MB
 * - RIFF/WAVE header
 * - PCM format (tag 1)
 * - Mono channel (1)
 * - 16,000 Hz sample rate
 * - 16-bit depth
 * - Valid data chunk with duration <= 45 seconds
 * - Non-silent audio content
 */
export function validateSpeakingAudio(
  buffer: Buffer,
  declaredMimeType?: string,
  /** The task's own limit (speaking-task-timing); 45 s when omitted. */
  maxDurationMs: number = MAX_DURATION_MS,
): AudioValidationResult {
  if (!buffer || buffer.length === 0) {
    throw new BadRequestException('Tệp âm thanh trống.');
  }

  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new BadRequestException(
      `Tệp âm thanh vượt quá giới hạn ${MAX_AUDIO_BYTES / (1024 * 1024)}MB.`,
    );
  }

  if (buffer.length < 44) {
    throw new BadRequestException(
      'Tệp âm thanh không hợp lệ: thiếu phần đầu WAV.',
    );
  }

  // Validate declared MIME if provided
  if (declaredMimeType) {
    const validMimes = [
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/vnd.wave',
      'application/octet-stream',
    ];
    if (!validMimes.includes(declaredMimeType.toLowerCase())) {
      throw new BadRequestException(
        `Định dạng âm thanh ${declaredMimeType} không được hỗ trợ. Chỉ nhận WAV PCM mono 16kHz.`,
      );
    }
  }

  // Byte-level RIFF / WAVE verification
  const riff = buffer.toString('ascii', 0, 4);
  const wave = buffer.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new BadRequestException('Tệp âm thanh không đúng định dạng WAV.');
  }

  // Parse RIFF chunks
  let offset = 12;
  let hasFmt = false;
  let hasData = false;

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataChunkOffset = 0;
  let dataChunkSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    offset += 8;

    if (chunkId === 'fmt ') {
      hasFmt = true;
      if (chunkSize < 16 || offset + 16 > buffer.length) {
        throw new BadRequestException('Tệp WAV không hợp lệ: phần fmt bị lỗi.');
      }
      audioFormat = buffer.readUInt16LE(offset);
      numChannels = buffer.readUInt16LE(offset + 2);
      sampleRate = buffer.readUInt32LE(offset + 4);
      bitsPerSample = buffer.readUInt16LE(offset + 14);
    } else if (chunkId === 'data') {
      hasData = true;
      dataChunkOffset = offset;
      dataChunkSize = chunkSize;
    }

    // Skip chunk payload (padded to even byte boundary per RIFF spec)
    offset += chunkSize;
    if (chunkSize % 2 === 1) {
      offset += 1;
    }
  }

  if (!hasFmt) {
    throw new BadRequestException('Tệp WAV không hợp lệ: thiếu phần fmt.');
  }

  if (audioFormat !== 1) {
    throw new BadRequestException(
      `Âm thanh phải là PCM tuyến tính (cần format tag 1, nhận ${audioFormat}).`,
    );
  }

  if (numChannels !== 1) {
    throw new BadRequestException(
      `Âm thanh phải là mono (1 kênh). Tệp hiện có ${numChannels} kênh.`,
    );
  }

  if (sampleRate !== 16000) {
    throw new BadRequestException(
      `Tần số lấy mẫu phải đúng 16000 Hz. Tệp hiện là ${sampleRate} Hz.`,
    );
  }

  if (bitsPerSample !== 16) {
    throw new BadRequestException(
      `Độ sâu bit phải là PCM 16-bit. Tệp hiện là ${bitsPerSample}-bit.`,
    );
  }

  if (!hasData || dataChunkSize <= 0) {
    throw new BadRequestException(
      'Tệp WAV không hợp lệ: thiếu dữ liệu âm thanh.',
    );
  }

  // Calculate actual duration
  const bytesPerSecond = sampleRate * numChannels * (bitsPerSample / 8); // 32,000 bytes/sec
  const availableData = Math.min(
    dataChunkSize,
    buffer.length - dataChunkOffset,
  );
  const durationMs = Math.round((availableData / bytesPerSecond) * 1000);

  if (durationMs > maxDurationMs) {
    throw new BadRequestException(
      `Âm thanh dài ${(durationMs / 1000).toFixed(1)} giây, vượt mức tối đa ${Math.round(maxDurationMs / 1000)} giây.`,
    );
  }

  if (durationMs < MIN_DURATION_MS) {
    throw new BadRequestException(
      `Âm thanh quá ngắn (${durationMs}ms). Hãy đọc rõ câu và thử lại.`,
    );
  }

  // Quality metrics analysis: RMS, peak amplitude, clipping, silence
  const sampleCount = Math.floor(availableData / 2);
  let sumSquare = 0;
  let peak = 0;
  let clippingCount = 0;

  for (let i = 0; i < sampleCount; i++) {
    const sample = buffer.readInt16LE(dataChunkOffset + i * 2);
    const normalized = sample / 32768.0;
    const absSample = Math.abs(normalized);
    sumSquare += normalized * normalized;
    if (absSample > peak) {
      peak = absSample;
    }
    if (absSample >= 0.99) {
      clippingCount++;
    }
  }

  const rms = Math.sqrt(sumSquare / (sampleCount || 1));
  const clippingRatio = clippingCount / (sampleCount || 1);
  const rmsDb = rms > 1e-7 ? Number((20 * Math.log10(rms)).toFixed(2)) : -100;
  const peakDb =
    peak > 1e-7 ? Number((20 * Math.log10(peak)).toFixed(2)) : -100;

  // Detect silence: virtually flat line or zero amplitude
  const isSilent = peak < 0.001 || rms < 0.0003;

  const levels = frameLevels(buffer, dataChunkOffset, sampleCount).sort(
    (a, b) => a - b,
  );
  const speechDb = Number(percentile(levels, 0.9).toFixed(2));
  const noiseDb = Number(percentile(levels, 0.1).toFixed(2));
  const snrDb = Number((speechDb - noiseDb).toFixed(2));

  return {
    isValid: true,
    durationMs,
    audioMimeType: 'audio/wav',
    quality: {
      durationMs,
      sampleRate,
      channels: numChannels,
      bitsPerSample,
      rmsDb,
      peakDb,
      clippingRatio: Number(clippingRatio.toFixed(4)),
      isSilent,
      speechDb,
      noiseDb,
      snrDb,
    },
  };
}

/**
 * Helper to construct PCM WAV buffers for testing and synthesis.
 */
export function createWavBuffer(options?: {
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  durationSeconds?: number;
  silent?: boolean;
  amplitude?: number;
}): Buffer {
  const sampleRate = options?.sampleRate ?? 16000;
  const channels = options?.channels ?? 1;
  const bitsPerSample = options?.bitsPerSample ?? 16;
  const durationSeconds = options?.durationSeconds ?? 1;
  const silent = options?.silent ?? false;
  const amplitude = options?.amplitude ?? 0.5;

  const totalSamples = Math.floor(sampleRate * durationSeconds);
  const bytesPerSample = bitsPerSample / 8;
  const dataSize = totalSamples * channels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);

  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  if (!silent) {
    if (bitsPerSample === 16) {
      for (let i = 0; i < totalSamples * channels; i++) {
        const val = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
        const intVal = Math.floor(val * 32767);
        buffer.writeInt16LE(
          Math.max(-32768, Math.min(32767, intVal)),
          44 + i * 2,
        );
      }
    } else if (bitsPerSample === 8) {
      for (let i = 0; i < totalSamples * channels; i++) {
        const val = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
        const intVal = Math.floor((val + 1) * 127.5);
        buffer.writeUInt8(Math.max(0, Math.min(255, intVal)), 44 + i);
      }
    }
  }

  return buffer;
}
