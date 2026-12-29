// A refused push answered as git's own server would answer it, so that git shows why.
const packet = (payload: Buffer | string): Buffer => {
  const body = Buffer.from(payload);

  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, '0')), body]);
};

const FLUSH = Buffer.from('0000');

/** What the client of a push said it can read, from after the NUL of its first command. */
export function readPushCapabilities(body: Buffer): string[] {
  const start = body.indexOf(0);
  if (start < 0) {
    return [];
  }

  const length = Number.parseInt(body.subarray(0, 4).toString('latin1'), 16);

  return body
    .subarray(start + 1, length)
    .toString('utf8')
    .trim()
    .split(' ');
}

/** The body of the answer (`application/x-git-receive-pack-result`): no ref changed, and each says why. */
export function refusedPushReport(refs: string[], reason: string, capabilities: string[]): Buffer {
  const line = reason.replaceAll('\n', ' ').slice(0, 1000);
  const report = Buffer.concat([packet('unpack ok\n'), ...refs.map((ref) => packet(`ng ${ref} ${line}\n`)), FLUSH]);
  if (!capabilities.includes('side-band-64k') && !capabilities.includes('side-band')) {
    return report;
  }

  // Band 2 is shown as `remote:` lines, band 1 carries the report.
  return Buffer.concat([packet(Buffer.concat([Buffer.from([2]), Buffer.from(`${line}\n`)])), packet(Buffer.concat([Buffer.from([1]), report])), FLUSH]);
}
