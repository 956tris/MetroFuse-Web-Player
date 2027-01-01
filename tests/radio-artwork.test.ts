import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshRadioTracks, MetroFusePluginRuntime } from '../src/lib/pluginRuntime';
import { readAppleCover, resolveAppleCover } from '../src/lib/appleArtwork';
import { getTmpfilesDownload, pickArtworkRendition, readArtworkParts } from '../src/lib/discordArtwork';
import type { Track } from '../src/types/models';

const appleHost = 'https://mvod.itunes.apple.com';
const base = new URL('/album/master.m3u8', appleHost);

describe('recommendation routing', () => {
  it('drops reissues of the seed and repeated recordings from radio pages', () => {
    const seed: Track = {
      id: 'album-version', title: 'Flashing Lights', artist: 'Kanye West, Dwele', album: 'Graduation',
      durationMs: 237_000, source: 'plugin', addedAt: 0,
    };
    const next = { ...seed, id: 'related-version', title: 'Good Life', durationMs: 207_000 };
    expect(freshRadioTracks([
      { ...seed, id: 'compilation-version', album: 'Compilation', durationMs: 237_800 },
      next,
      { ...next, id: 'reissued-related', durationMs: 206_000 },
      { ...seed, id: 'other-version', title: 'Flashing Lights (Live)', durationMs: 190_000 },
    ], [seed]).map((track) => track.id)).toEqual(['related-version', 'other-version']);
  });

  it('uses raw provider IDs, scopes pagination to the original catalog, and ignores a repeated cursor', async () => {
    const spotify = 'metrofuse.spotify';
    const youtube = 'metrofuse.youtube-music';
    const track: Track = {
      id: 'plugin:' + spotify + ':spotify:track:seed',
      providerTrackId: 'plugin:' + spotify + ':spotify:track:seed',
      source: 'plugin', pluginId: spotify, title: 'Seed', artist: 'Artist', album: 'Album',
      durationMs: 201_000, addedAt: 0, extras: { youtube: 'abc123XYZ45' },
    };
    const spotifyRecommendations = vi.fn().mockResolvedValue({ tracks: [] });
    const wrongYoutubeCatalog = vi.fn().mockResolvedValue({ tracks: [] });
    const youtubeRecommendations = vi.fn()
      .mockResolvedValueOnce({
        tracks: [{ id: 'first', title: 'First', durationMs: 120_000 }, { id: 'first', title: 'Duplicate' }],
        continuation: 'next',
      })
      .mockResolvedValueOnce({ tracks: [{ id: 'second', title: 'Second' }], continuation: 'next' });
    const runtime = new MetroFusePluginRuntime();
    // Supply installed catalog handlers without IndexedDB or a real provider account.
    Object.assign(runtime, { active: new Map([
      [youtube, { catalogProviders: new Map([
        ['other', { recommendations: wrongYoutubeCatalog }],
        ['radio', { recommendations: youtubeRecommendations }],
      ]) }],
      [spotify, { catalogProviders: new Map([['spotify', { recommendations: spotifyRecommendations }]]) }],
    ]) });
    const first = await runtime.fetchRecommendations(track);
    expect(spotifyRecommendations).toHaveBeenCalledWith(expect.objectContaining({
      identity: expect.objectContaining({ canonicalId: 'spotify:track:seed' }),
    }));
    expect(first.tracks).toHaveLength(1);
    expect(first.tracks[0]).toMatchObject({ pluginId: youtube, durationMs: 120_000 });
    expect(first.continuation).toEqual({ pluginId: youtube, catalogId: 'radio', token: 'next' });
    const second = await runtime.fetchRecommendations(track, { continuation: first.continuation });
    expect(spotifyRecommendations).toHaveBeenCalledTimes(1);
    expect(wrongYoutubeCatalog).toHaveBeenCalledTimes(1);
    expect(youtubeRecommendations).toHaveBeenLastCalledWith(expect.objectContaining({
      identity: expect.objectContaining({ identifiers: expect.objectContaining({ youtube: 'abc123XYZ45' }) }),
      continuation: 'next',
    }));
    expect(second.tracks[0].title).toBe('Second');
    expect(second.continuation).toBeNull();
  });
});

describe('animated Apple Music artwork', () => {
  it('selects the square editorial cover and ignores untrusted artwork URLs', () => {
    expect(readAppleCover(
      '{"motionDetailSquare":{"previewFrame":{"width":800},"video":"' + base.href + '"}}',
    )).toBe(base.href);
    expect(readAppleCover('{"motionDetailSquare":{"video":"https://example.com/foreign.m3u8"}}')).toBeNull();
    expect(readAppleCover('{"motionDetailTall":{"video":"' + base.href + '"}}')).toBe(base.href);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('finds the correct album through the lead artist when search misses a collaboration', async () => {
    const track: Track = {
      id: 'fixture', title: '9 bitches', artist: 'Ken Carson, ApolloRed1',
      album: '', durationMs: 178_000, source: 'plugin', addedAt: 0,
    };
    const correct = {
      artistName: 'Ken Carson & ApolloRed1', trackName: '9 bitches',
      collectionName: 'xperiment - cartunez', trackTimeMillis: 178286,
      collectionViewUrl: 'https://music.apple.com/us/album/9-bitches/6805723370?i=6805723738',
    };
    vi.stubGlobal('navigator', { language: 'en-US' });
    const requests: URL[] = [];
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      const url = new URL(init.body ? JSON.parse(String(init.body)).url : _path);
      requests.push(url);
      let results: object[] = [];
      if (url.searchParams.get('entity') === 'musicArtist') results = [{ artistName: 'Ken Carson', artistId: 1434801023 }];
      if (url.pathname === '/lookup') results = [
        { ...correct, artistName: 'Ken Carson & Another Artist', collectionViewUrl: 'https://music.apple.com/us/album/999' },
        { ...correct, trackTimeMillis: 76_000, collectionViewUrl: 'https://music.apple.com/us/album/998' },
        correct,
      ];
      if (init.body) {
        return Response.json({ status: 200, body: '{"motionDetailSquare":{"video":"' + base.href + '"}}' });
      }
      return Response.json({ results });
    });

    expect(await resolveAppleCover(track, new AbortController().signal)).toMatchObject({ motionUrl: base.href });
    expect(requests.map((url) => url.pathname)).toEqual(['/search', '/search', '/lookup', '/us/album/6805723370']);
    expect(requests[0].searchParams.get('term')).toBe('9 bitches Ken Carson');
  });

  it('searches Apple directly and reuses one album page across tracks and simultaneous lookups', async () => {
    const track: Track = {
      id: 'fixture-drake', title: 'Not You Too', artist: 'Drake, Chris Brown', album: 'Dark Lane Demo Tapes',
      durationMs: 269_680, source: 'plugin', addedAt: 0, extras: { explicit: 'true' },
    };
    vi.stubGlobal('navigator', { language: 'en-US' });
    const request = vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/api/proxy') {
        expect(JSON.parse(String(init.body)).url).toBe('https://music.apple.com/us/album/1511049637');
        return Response.json({ status: 200, body: '{"motionDetailSquare":{"video":"' + base.href + '"}}' });
      }
      const url = new URL(path);
      expect(url.origin).toBe('https://itunes.apple.com');
      expect(url.searchParams.get('entity')).toBe('album');
      return Response.json({ results: [{
        artistName: 'Drake', collectionName: 'Dark Lane Demo Tapes', collectionExplicitness: 'cleaned',
        collectionViewUrl: 'https://music.apple.com/us/album/dark-lane-demo-tapes/1511049637',
      }] });
    });
    vi.stubGlobal('fetch', request);
    const { signal } = new AbortController();
    const covers = await Promise.all([resolveAppleCover(track, signal), resolveAppleCover(track, signal)]);
    expect(covers).toEqual([{ motionUrl: base.href }, { motionUrl: base.href }]);
    expect(await resolveAppleCover({ ...track, title: 'Time Flies', artist: 'Drake' }, signal)).toEqual(covers[0]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('uses a working motion cover from another edition and caches it across explicitness flags', async () => {
    const track: Track = {
      id: 'fixture-don', title: 'Body', artist: 'Don Toliver', album: 'OCTANE',
      durationMs: 155_753, source: 'plugin', addedAt: 0, extras: { explicit: 'false' },
    };
    const release = { artistId: 1237012992, artistName: 'Don Toliver', collectionName: 'OCTANE' };
    const staticAlbum = 'https://music.apple.com/us/album/1873328276';
    const animatedAlbum = 'https://music.apple.com/us/album/1871258329';
    vi.stubGlobal('navigator', { language: 'en-US' });
    const albums: string[] = [];
    const request = vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/api/proxy') {
        const { url } = JSON.parse(String(init.body));
        albums.push(url);
        const body = url === animatedAlbum ? '{"motionDetailSquare":{"video":"' + base.href + '"}}' : '<html />';
        return Response.json({ status: 200, body });
      }
      const url = new URL(path);
      if (url.pathname === '/lookup') {
        expect(url.searchParams.get('id')).toBe(String(release.artistId));
        return Response.json({ results: [
          { ...release, collectionViewUrl: staticAlbum, collectionExplicitness: 'cleaned' },
          { ...release, collectionName: 'Another Album', collectionViewUrl: 'https://music.apple.com/us/album/777' },
          { ...release, collectionViewUrl: animatedAlbum, collectionExplicitness: 'explicit' },
        ] });
      }
      return Response.json({ results: [{ ...release, collectionViewUrl: staticAlbum, collectionExplicitness: 'cleaned' }] });
    });
    vi.stubGlobal('fetch', request);
    const { signal } = new AbortController();
    expect(await resolveAppleCover(track, signal)).toEqual({ motionUrl: base.href });
    expect(await resolveAppleCover({ ...track, extras: { explicit: 'true' } }, signal)).toEqual({ motionUrl: base.href });
    expect(albums).toEqual([staticAlbum, animatedAlbum]);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('matches the featured artist in Apple’s track title when album metadata is absent', async () => {
    const track: Track = {
      id: 'fixture-feat', title: 'Not You Too', artist: 'Drake, Chris Brown', album: '',
      durationMs: 269_680, source: 'plugin', addedAt: 0,
    };
    vi.stubGlobal('navigator', { language: 'en-GB' });
    const request = vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/api/proxy') {
        expect(JSON.parse(String(init.body)).url).toBe('https://music.apple.com/gb/album/1511049637');
        return Response.json({ status: 200, body: '{"motionDetailSquare":{"video":"' + base.href + '"}}' });
      }
      expect(new URL(path).searchParams.get('term')).toBe('Not You Too Drake');
      return Response.json({ results: [{
        trackName: 'Not You Too (feat. Chris Brown)', artistName: 'Drake', trackTimeMillis: 269_680,
        collectionViewUrl: 'https://music.apple.com/gb/album/not-you-too/1511049637?i=1511049656',
      }] });
    });
    vi.stubGlobal('fetch', request);
    expect(await resolveAppleCover(track, new AbortController().signal)).toEqual({ motionUrl: base.href });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('uses the signed GIF preview published by tmpfiles', () => {
    const page = new URL('https://tmpfiles.org/w8e2eY4tFH6Q/cover.gif');
    const download = 'https://tmpfiles.org/dl/1798837885.a1f106361754f1d9/w8e2eY4tFH6Q/cover.gif';
    expect(getTmpfilesDownload(page, '<img id="img_preview" src="' + download + '"/>')).toBe(download);
    expect(() => getTmpfilesDownload(page, '<img id="img_preview" src="https://example.com/cover.gif"/>')).toThrow();
  });

  it('selects a silent AVC rendition and reads its fragmented MP4 byte ranges', () => {
    const master = '#EXTM3U\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=384x384,CODECS="avc1.42E01E,mp4a.40.2"\naudio.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=110,RESOLUTION=486x486,CODECS="avc1.64001f"\nsquare.m3u8\n';
    const rendition = pickArtworkRendition(master, base);
    expect(rendition.href).toBe(appleHost + '/album/square.m3u8');
    const parts = readArtworkParts('#EXTM3U\n#EXT-X-MAP:URI="video.mp4",BYTERANGE="877@0"\n' +
      '#EXTINF:3.8,\n#EXT-X-BYTERANGE:500@877\nvideo.mp4\n' +
      '#EXTINF:3.8,\n#EXT-X-BYTERANGE:400\nvideo.mp4\n' +
      '#EXTINF:3.8,\n#EXT-X-BYTERANGE:450\nvideo.mp4\n', rendition);
    expect(parts.map(({ range }) => range)).toEqual(['bytes=0-876', 'bytes=877-1376', 'bytes=1377-1776']);
  });
});
