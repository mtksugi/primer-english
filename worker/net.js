export class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function publicUrl(input, base) {
  let url;
  try {
    url = new URL(input, base);
  } catch {
    throw new RequestError('RSSや音声のURLを確認してください。');
  }
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !host.includes('.') ||
    /^[\d.]+$/.test(host) ||
    host.includes(':') ||
    /\.(localhost|local|internal|test|invalid)$/.test(host)
  ) {
    throw new RequestError(
      'インターネットで公開された番組のURLを指定してください。',
    );
  }
  url.protocol = 'https:';
  url.hash = '';
  // The BBC feed still contains HTTP-only selector paths; request its HTTPS enclosure.
  if (host === 'open.live.bbc.co.uk')
    url.pathname = url.pathname.replace('/proto/http/', '/proto/https/');
  return url.href;
}

export async function openPublic(
  input,
  { headers, fetcher = fetch, timeout = 50000 } = {},
) {
  let url = publicUrl(input);
  for (let i = 0; i <= 6; i++) {
    const response = await fetcher(url, {
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(timeout),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      url = publicUrl(location, url);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RequestError(
        '配信元から取得できませんでした（HTTP ' + response.status + '）。',
        502,
      );
    }
    return response;
  }
  throw new RequestError('配信元の転送先を確認できませんでした。', 502);
}

export function concatBytes(chunks, total) {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function download(
  input,
  {
    limit,
    headers,
    format = 'text',
    fetcher = fetch,
    withHeaders = false,
  } = {},
) {
  const response = await openPublic(input, { headers, fetcher });
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new RequestError(
      '配信ファイルが処理できるサイズを超えています。',
      422,
    );
  }
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  if (reader)
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new RequestError(
          '配信ファイルが処理できるサイズを超えています。',
          422,
        );
      }
      chunks.push(value);
    }
  const bytes = concatBytes(chunks, size);
  const data = format === 'bytes' ? bytes : new TextDecoder().decode(bytes);
  return withHeaders
    ? { data, headers: response.headers, status: response.status }
    : data;
}
