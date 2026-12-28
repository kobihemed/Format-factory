export interface WaveformData {
  peaks: number[];
  duration: number;
}

export async function extractWaveform(
  file: File,
  barCount = 160,
): Promise<WaveformData | null> {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const arrayBuffer = await file.arrayBuffer();
    const ctx = new AudioCtx();
    try {
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const channelData = audioBuffer.getChannelData(0);
      const blockSize = Math.max(1, Math.floor(channelData.length / barCount));
      const peaks: number[] = [];
      let maxPeak = 0.001;

      for (let i = 0; i < barCount; i++) {
        const start = i * blockSize;
        const end = Math.min(start + blockSize, channelData.length);
        let peak = 0;
        // Sample stride for fast decoding on long tracks
        const step = Math.max(1, Math.floor((end - start) / 64));
        for (let j = start; j < end; j += step) {
          const v = Math.abs(channelData[j]);
          if (v > peak) peak = v;
        }
        peaks.push(peak);
        if (peak > maxPeak) maxPeak = peak;
      }

      const normalized = peaks.map((p) => Math.max(0.06, p / maxPeak));
      return {
        peaks: normalized,
        duration: audioBuffer.duration,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return null;
  }
}
