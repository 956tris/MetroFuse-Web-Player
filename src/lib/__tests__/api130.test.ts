import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { unpackMfpArchive, MetroFusePluginRuntime } from '../pluginRuntime';

const TEST_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x0c, 0x02,
  0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
  0x60, 0x02, 0x7f, 0x7f, 0x00,
  0x03, 0x03, 0x02, 0x00, 0x01,
  0x05, 0x03, 0x01, 0x00, 0x01,
  0x07, 0x1c, 0x03,
  0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
  0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
  0x09, 0x77, 0x72, 0x69, 0x74, 0x65, 0x42, 0x79, 0x74, 0x65, 0x00, 0x01,
  0x0a, 0x13, 0x02,
  0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
  0x09, 0x00, 0x20, 0x00, 0x20, 0x01, 0x3a, 0x00, 0x00, 0x0b,
]);

describe('Plugin API 1.3.0 (WASM + binary assets + BYTE_STREAM)', () => {
  it('unpacks .wasm binary files intact inside .mfp archives', async () => {
    const manifest = JSON.stringify({
      id: 'test.web.wasm',
      name: 'Web WASM Test',
      version: '1.0.0',
      author: 'MetroFuse',
      api: '1.3.0',
      runtime: 'javascript',
      platforms: ['desktop', 'android', 'web'],
      script: 'index.js',
      capabilities: ['audio', 'wasm'],
    });
    const archive = zipSync({
      'manifest.json': strToU8(manifest),
      'index.js': strToU8('globalThis.plugin = { async init() {} };'),
      'core.wasm': TEST_WASM,
    });
    const record = await unpackMfpArchive(archive.buffer as ArrayBuffer);
    expect(record.manifest.api).toBe('1.3.0');
    expect(record.binaryFiles?.['core.wasm']).toBeTruthy();
    const decoded = Uint8Array.from(atob(record.binaryFiles!['core.wasm']), (c) => c.charCodeAt(0));
    expect(Array.from(decoded)).toEqual(Array.from(TEST_WASM));
  });

  it('executes WASM and materializes BYTE_STREAM audio into a playable blob URL', async () => {
    const manifest = JSON.stringify({
      id: 'test.web.bytestream',
      name: 'Web ByteStream Test',
      version: '1.0.0',
      author: 'MetroFuse',
      api: '1.3.0',
      runtime: 'javascript',
      platforms: ['web'],
      script: 'index.js',
      capabilities: ['audio', 'wasm'],
    });
    const script = `
      let mod;
      globalThis.plugin = {
        async init(host) {
          const raw = await host.readAssetBytes('core.wasm');
          if (raw[0] !== 0 || raw[1] !== 97) throw Error('Invalid wasm bytes');
          mod = await host.wasm.load('core.wasm');
          if (mod.call('add', 19, 23) !== 42) throw Error('add failed');
          mod.writeMemory(0, new Uint8Array([10, 20, 30, 40]));
          mod.call('writeByte', 4, 50);
          host.audioSource('test.web.audio', { transports: ['BYTE_STREAM'] }, async () => {
            const locator = host.openByteStream({
              size: 5,
              mimeType: 'application/octet-stream',
              read(offset, length) {
                if (offset >= 5) return null;
                return mod.readBytes(offset, Math.min(length, 5 - offset));
              }
            });
            return {
              stream: {
                transport: 'BYTE_STREAM',
                locator,
                mimeType: 'application/octet-stream',
                contentLength: 5
              }
            };
          });
        },
        dispose() {
          if (mod) mod.dispose();
        }
      };
    `;
    const archive = zipSync({
      'manifest.json': strToU8(manifest),
      'index.js': strToU8(script),
      'core.wasm': TEST_WASM,
    });
    const record = await unpackMfpArchive(archive.buffer as ArrayBuffer);
    const runtime = new MetroFusePluginRuntime();
    const internal = runtime as unknown as {
      installed: Map<string, typeof record>;
      activate: (id: string) => Promise<void>;
      deactivate: (id: string) => Promise<void>;
      createHostContext: (rec: typeof record, st: unknown) => {
        readAssetBytes: (p: string) => Promise<Uint8Array>;
        wasm: {
          load: (p: string) => Promise<{
            exports: () => string[];
            call: (fn: string, ...args: number[]) => unknown;
            memorySize: () => number;
            writeMemory: (o: number, d: Uint8Array) => void;
            readBytes: (o: number, l: number) => Uint8Array;
            dispose: () => void;
          }>;
        };
        openByteStream: (spec: { size: number; mimeType: string; read: (o: number, l: number) => Uint8Array | null }) => string;
      };
    };

    const state = {
      record,
      blobUrls: [],
      streamBlobUrls: [],
      wasmInstances: new Map(),
      byteStreams: new Map(),
      audioSources: new Map(),
      metadataSources: new Map(),
      lyricsProviders: new Map(),
      searchProviders: new Map(),
      catalogProviders: new Map(),
      homeProviders: [],
      actions: new Map(),
      services: new Map(),
      uiContributions: new Map(),
      unsubscribers: [],
      loginState: { loggedIn: false },
    };
    const host = internal.createHostContext(record, state);
    const raw = await host.readAssetBytes('core.wasm');
    expect(raw[0]).toBe(0);
    expect(raw[1]).toBe(0x61);
    const mod = await host.wasm.load('core.wasm');
    expect(mod.exports()).toContain('add');
    expect(mod.exports()).toContain('writeByte');
    expect(mod.call('add', 19, 23)).toBe(42);
    expect(mod.memorySize()).toBeGreaterThanOrEqual(65536);
    mod.writeMemory(0, new Uint8Array([10, 20, 30, 40]));
    mod.call('writeByte', 4, 50);
    expect(Array.from(mod.readBytes(0, 5))).toEqual([10, 20, 30, 40, 50]);

    const locator = host.openByteStream({
      size: 5,
      mimeType: 'application/octet-stream',
      read: (offset, length) => (offset >= 5 ? null : mod.readBytes(offset, Math.min(length, 5 - offset))),
    });
    expect(locator.startsWith('metrofuse-stream://test.web.bytestream/')).toBe(true);
    state.audioSources.set('test.web.audio', {
      lossless: false,
      codecs: [],
      resolve: async () => ({ stream: { transport: 'BYTE_STREAM', locator, mimeType: 'application/octet-stream', contentLength: 5 } }),
    });
    internal.installed.set(record.id, record);
    (runtime as unknown as { active: Map<string, typeof state> }).active.set(record.id, state);

    const resolved = await runtime.resolveAudioStream({
      id: 't1',
      title: 'Test',
      artist: 'Tester',
      album: '',
      durationMs: 1000,
      source: 'plugin',
      addedAt: Date.now(),
    });
    expect(resolved.stream?.transport).toBe('DIRECT');
    expect(resolved.stream?.locator.startsWith('blob:')).toBe(true);
    expect(resolved.stream?.contentLength).toBe(5);
    expect(resolved.stream?.attributes?.originalTransport).toBe('BYTE_STREAM');

    mod.dispose();
    await internal.deactivate(record.id);
  });
});
