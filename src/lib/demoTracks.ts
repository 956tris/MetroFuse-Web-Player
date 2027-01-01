import type { Track } from '../types/models';

interface DemoSpec {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  chords: number[][];
  bpm: number;
  accentA: string;
  accentB: string;
  accentC: string;
  mlxLyrics: string;
}

const DEMO_SPECS: DemoSpec[] = [
  {
    id: 'demo:midnight-pulse',
    title: 'Midnight Pulse (Hi-Res Demo)',
    artist: 'MetroFuse Studio',
    album: 'Material Resonance Vol. 1',
    durationSec: 28,
    chords: [
      [220.0, 261.63, 329.63, 392.0], // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0], // G6
      [164.81, 196.0, 246.94, 329.63], // Em7
    ],
    bpm: 92,
    accentA: '#4f378b',
    accentB: '#d0bcff',
    accentC: '#efb8c8',
    mlxLyrics: `[meta]
mlx_version=1.0
provider=MetroFuse Studio
sync_type=word

[lyrics]
[part:00:00.000~00:13.500] Verse 1
[00:01.000~00:05.200|v1] <00:01.000>Neon <00:01.700>signals <00:02.500>drifting <00:03.300>through <00:04.000>the <00:04.400>lavender <00:05.000>night
[00:06.000~00:10.500|v1] <00:06.000>Lossless <00:06.900>harmonics <00:07.800>in <00:08.200>twenty-four <00:09.100>bit <00:09.700>light
[00:11.000~00:14.200|v1] <00:11.000>Every <00:11.600>frequency <00:12.500>mapped <00:13.100>in <00:13.500>gold
[part:00:14.500~00:27.500] Chorus
[00:15.000~00:19.200|v1] <00:15.000>Your <00:15.500>music, <00:16.300>your <00:16.800>sources, <00:17.800>your <00:18.300>sound
[00:20.000~00:24.200|v1] <00:20.000>Offline <00:20.800>first <00:21.500>where <00:22.000>clarity <00:23.000>is <00:23.500>found
[00:24.500~00:27.500|v1] <00:24.500>MetroFuse <00:25.600>resonates <00:26.600>on`,
  },
  {
    id: 'demo:rose-velvet',
    title: 'Velvet Horizon (Studio PCM)',
    artist: 'Aurora Signal',
    album: 'Roselight Sessions',
    durationSec: 26,
    chords: [
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 440.0], // Am
      [293.66, 349.23, 440.0, 523.25], // Dm7
      [196.0, 246.94, 349.23, 392.0], // G7
    ],
    bpm: 84,
    accentA: '#7b2949',
    accentB: '#ffb1c8',
    accentC: '#efbd94',
    mlxLyrics: `[meta]
mlx_version=1.0
provider=MetroFuse Studio
sync_type=word

[lyrics]
[part:00:00.000~00:25.500] Ambient Suite
[00:01.200~00:06.000|v1] <00:01.200>Rose <00:02.000>petals <00:02.900>glow <00:03.700>across <00:04.500>the <00:05.000>glass
[00:07.000~00:12.000|v1] <00:07.000>Warm <00:07.800>analog <00:08.900>chords <00:09.900>begin <00:10.700>to <00:11.200>pass
[00:13.000~00:18.500|v1] <00:13.000>Shape <00:13.800>the <00:14.300>spectrum <00:15.400>with <00:16.200>ten <00:16.900>smooth <00:17.700>bands
[00:19.500~00:25.000|v1] <00:19.500>Pure <00:20.400>sound <00:21.300>living <00:22.400>in <00:23.100>your <00:23.800>hands`,
  },
  {
    id: 'demo:crimson-drift',
    title: 'Crimson Matrix (Modular Synth)',
    artist: 'KMP Wave Collective',
    album: 'Plugin Architecture OST',
    durationSec: 24,
    chords: [
      [146.83, 220.0, 261.63, 349.23], // Dm7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [130.81, 196.0, 261.63, 329.63], // C
      [164.81, 207.65, 246.94, 329.63], // E7
    ],
    bpm: 108,
    accentA: '#93000a',
    accentB: '#ffb4ab',
    accentC: '#e5c18d',
    mlxLyrics: `[meta]
mlx_version=1.0
provider=MetroFuse Studio
sync_type=word

[lyrics]
[00:01.000~00:05.500|v1] <00:01.000>Drop <00:01.700>in <00:02.200>a <00:02.700>plugin, <00:03.700>expand <00:04.600>the <00:05.000>core
[00:06.500~00:11.500|v1] <00:06.500>Universal <00:07.800>modules <00:08.900>open <00:09.800>every <00:10.600>door
[00:12.500~00:17.500|v1] <00:12.500>Crimson <00:13.500>dots <00:14.300>pulse <00:15.100>in <00:15.700>perfect <00:16.700>time
[00:18.500~00:23.000|v1] <00:18.500>Built <00:19.300>for <00:19.900>the <00:20.400>web, <00:21.300>ready <00:22.200>to <00:22.600>shine`,
  },
];

function createArtworkSvgDataUrl(spec: DemoSpec): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${spec.accentA}"/>
        <stop offset="60%" stop-color="#14121b"/>
        <stop offset="100%" stop-color="${spec.accentC}"/>
      </linearGradient>
      <radialGradient id="r" cx="35%" cy="30%" r="60%">
        <stop offset="0%" stop-color="${spec.accentB}" stop-opacity="0.72"/>
        <stop offset="100%" stop-color="${spec.accentA}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="512" height="512" rx="48" fill="url(#g)"/>
    <circle cx="200" cy="180" r="190" fill="url(#r)"/>
    <circle cx="340" cy="340" r="120" fill="${spec.accentC}" fill-opacity="0.22"/>
    <path d="M56 320 Q 128 240, 200 310 T 344 290 T 456 320" fill="none" stroke="${spec.accentB}" stroke-width="10" stroke-linecap="round" opacity="0.88"/>
    <path d="M56 355 Q 140 295, 224 345 T 392 330 T 456 355" fill="none" stroke="${spec.accentC}" stroke-width="5" stroke-linecap="round" opacity="0.65"/>
    <text x="48" y="446" fill="#ffffff" font-family="sans-serif" font-size="22" font-weight="700" opacity="0.92">${spec.album}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
}

function synthesizeWav24Bit(spec: DemoSpec): Blob {
  const sampleRate = 48000;
  const channels = 2;
  const bitsPerSample = 24;
  const bytesPerSample = 3;
  const totalSamples = Math.floor(sampleRate * spec.durationSec);
  const dataSize = totalSamples * channels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const beatSec = 60 / spec.bpm;
  const chordSec = beatSec * 4;
  let offset = 44;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const chordIdx = Math.floor(t / chordSec) % spec.chords.length;
    const chord = spec.chords[chordIdx];
    const localT = t % chordSec;
    const env = Math.min(1, localT / 0.14) * Math.min(1, (chordSec - localT) / 0.25);
    const fadeIn = Math.min(1, t / 0.6);
    const fadeOut = Math.min(1, (spec.durationSec - t) / 1.2);
    const masterEnv = fadeIn * fadeOut;

    // Warm electric-piano / pad chord + gentle sub bass + stereo shimmer arp
    let left = 0;
    let right = 0;
    for (let n = 0; n < chord.length; n++) {
      const f = chord[n];
      const lWave = Math.sin(2 * Math.PI * f * t) + 0.22 * Math.sin(2 * Math.PI * f * 2 * t);
      const rWave = Math.sin(2 * Math.PI * (f * 1.0025) * t + 0.3) + 0.22 * Math.sin(2 * Math.PI * f * 2 * t);
      left += lWave * 0.14;
      right += rWave * 0.14;
    }

    // Soft bass root
    const bassFreq = chord[0] / 2;
    const bassBeat = t % beatSec;
    const bassEnv = Math.exp(-bassBeat * 3.8);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.26 * bassEnv;

    // Plucky arpeggio note on eighth-note grid
    const arpStep = Math.floor(t / (beatSec / 2));
    const arpLocal = t % (beatSec / 2);
    const arpFreq = chord[arpStep % chord.length] * 2;
    const arpEnv = Math.exp(-arpLocal * 9.5) * 0.16;
    const arp = Math.sin(2 * Math.PI * arpFreq * t) * arpEnv;
    const pan = (arpStep % 2 === 0 ? 0.72 : 0.28);

    const sampleL = Math.max(-0.95, Math.min(0.95, (left * env + bass + arp * pan) * masterEnv));
    const sampleR = Math.max(-0.95, Math.min(0.95, (right * env + bass + arp * (1 - pan)) * masterEnv));

    const intL = Math.round(sampleL * 8388607);
    const intR = Math.round(sampleR * 8388607);

    view.setUint8(offset++, intL & 0xff);
    view.setUint8(offset++, (intL >> 8) & 0xff);
    view.setUint8(offset++, (intL >> 16) & 0xff);

    view.setUint8(offset++, intR & 0xff);
    view.setUint8(offset++, (intR >> 8) & 0xff);
    view.setUint8(offset++, (intR >> 16) & 0xff);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function generateDemoTracks(): Array<{ track: Track; blob: Blob }> {
  const now = Date.now();
  return DEMO_SPECS.map((spec, idx) => {
    const blob = synthesizeWav24Bit(spec);
    const track: Track = {
      id: spec.id,
      title: spec.title,
      artist: spec.artist,
      album: spec.album,
      durationMs: spec.durationSec * 1000,
      artworkUrl: createArtworkSvgDataUrl(spec),
      source: 'demo',
      fileName: `${spec.artist} - ${spec.title}.wav`,
      mimeType: 'audio/wav',
      embeddedLyrics: spec.mlxLyrics,
      format: {
        container: 'WAV',
        codec: 'PCM',
        sampleRateHz: 48000,
        bitDepth: 24,
        channels: 2,
        bitrateKbps: 2304,
        lossless: true,
        hiRes: true,
        fileSizeBytes: blob.size,
        badgeLabel: 'PCM · 24-bit · 48 kHz',
      },
      addedAt: now - idx * 1000,
      playCount: 0,
      liked: idx === 0,
    };
    return { track, blob };
  });
}
