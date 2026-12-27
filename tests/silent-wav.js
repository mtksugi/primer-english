export function silentWav(seconds) {
  const rate = 8000;
  const size = seconds * rate * 2;
  const bytes = Buffer.alloc(size + 44);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(size + 36, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(2 * rate, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(size, 40);
  return bytes;
}

// A Playwright route handler that answers range requests like a podcast host.
export const serveWav = (body) => (route) => {
  const range = /^bytes=(\d+)-(\d*)$/.exec(
    route.request().headers()['range'] ?? '',
  );
  if (!range)
    return route.fulfill({
      contentType: 'audio/wav',
      headers: { 'accept-ranges': 'bytes' },
      body,
    });
  const start = Number(range[1]);
  const end = Math.min(
    range[2] ? Number(range[2]) : body.length - 1,
    body.length - 1,
  );
  return route.fulfill({
    status: 206,
    contentType: 'audio/wav',
    headers: {
      'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${body.length}`,
    },
    body: body.subarray(start, end + 1),
  });
};
