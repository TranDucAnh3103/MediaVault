import { expect, it, vi } from 'vitest';
import { buildXBackupScannerScript } from '../modules/upload/xBrowserScripts';

function timeline(entries: object[]) {
  return { data: { user: { result: { timeline: { instructions: [{ entries }] } } } } };
}

function photoEntry(id: string) {
  return {
    content: { itemContent: { tweet_results: { result: {
      rest_id: id,
      core: { user_results: { result: { core: { screen_name: 'artist', name: 'Artist' } } } },
      legacy: { entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/image.jpg' }] } },
    } } } },
  };
}

async function exportCatalog(respond: (url: URL) => object, cookie = 'ct0=test; twid=u%3D9001') {
  const files: string[] = [];
  const warn = vi.fn();
  const fetch = vi.fn(async (rawURL: string) => ({ ok: true, json: async () => respond(new URL(rawURL)) }));
  const globals = {
    location: { origin: 'https://x.com' },
    document: {
      cookie,
      querySelectorAll: () => [],
      createElement: () => ({ click() {} }),
    },
    fetch,
    console: { log() {}, warn },
    Blob: class { constructor(parts: string[]) { files.push(parts[0]); } },
    URL: { createObjectURL: () => 'blob:catalog' },
  };
  const run = new Function(...Object.keys(globals), `return ${buildXBackupScannerScript()}`);
  await run(...Object.values(globals));
  return { files: files.map((file) => JSON.parse(file)), warn, fetch };
}

it('exports Likes after a cursor-only page and allows repeating the export', async () => {
  function respond(url: URL) {
    if (url.pathname.endsWith('/Bookmarks')) return timeline([]);
    const variables = JSON.parse(url.searchParams.get('variables')!);
    expect(variables.userId).toBe('9001');
    if (!variables.cursor) return timeline([{ content: { cursorType: 'Bottom', value: 'next' } }]);
    expect(variables.cursor).toBe('next');
    return timeline([photoEntry('123'), photoEntry('123')]);
  }

  for (let run = 0; run < 2; run++) {
    const { files, warn, fetch } = await exportCatalog(respond);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
    expect(files).toEqual([expect.objectContaining({
      count: 1,
      items: [expect.objectContaining({ tweet_id: '123', source: 'likes', author_handle: 'artist' })],
    })]);
  }
});

it('exports Bookmarks and reports a GraphQL error from Likes', async () => {
  const { files, warn } = await exportCatalog((url) => url.pathname.endsWith('/Bookmarks')
    ? timeline([photoEntry('456')])
    : { errors: [{ message: 'Likes query rejected' }] });

  expect(files[0].items).toEqual([expect.objectContaining({ source: 'bookmarks' })]);
  expect(warn).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Likes query rejected'));
});

it('reports a missing account ID without downloading an empty file', async () => {
  const { files, warn } = await exportCatalog((url) => url.pathname.endsWith('/Bookmarks') ? timeline([]) : {}, 'ct0=test');

  expect(files).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Không xác định được ID'));
});
