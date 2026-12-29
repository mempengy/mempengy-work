// Large files. The host's answer to a batch names where each file goes. Storage elsewhere is reached directly, with what the answer
// says. An address on the host itself needs the person's credential, so it is pointed back at the git address, and the authorisation
// the host put in the answer (GitLab repeats the request's own) is taken out.
import { isRecord } from '@mempengy/shared/guards';

const OID = '[0-9a-f]{64}';

/** Where hosts keep large files on their own address. */
export const LFS_ROUTES: readonly { method: string; path: RegExp }[] = [
  { method: 'GET', path: new RegExp(`/(info/lfs|gitlab-lfs)/objects/${OID}(/\\d+)?$`) },
  { method: 'PUT', path: new RegExp(`/(info/lfs|gitlab-lfs)/objects/${OID}(/\\d+)?$`) },
  { method: 'POST', path: /\/info\/lfs\/(objects\/)?verify$/ }
];

export const isLfsBatch = (path: string) => path.endsWith('/info/lfs/objects/batch');

function rewriteAction(action: unknown, toGitAddress: (href: string) => string | undefined): unknown {
  const href = isRecord(action) && typeof action.href === 'string' ? toGitAddress(action.href) : undefined;
  if (!isRecord(action) || !href) {
    return action;
  }

  const headers = Object.entries(isRecord(action.header) ? action.header : {}).filter(([name]) => name.toLowerCase() !== 'authorization');

  return { ...action, href, header: Object.fromEntries(headers) };
}

/** The batch answer with the host's own addresses pointed at the git address. `toGitAddress` gives nothing for another host's. */
export function rewriteBatch(body: Buffer, toGitAddress: (href: string) => string | undefined): Buffer {
  let answer: unknown;
  try {
    answer = JSON.parse(body.toString('utf8'));
  } catch {
    return body;
  }

  if (!isRecord(answer) || !Array.isArray(answer.objects)) {
    return body;
  }

  const objects = answer.objects.map((object: unknown) => {
    if (!isRecord(object) || !isRecord(object.actions)) {
      return object;
    }

    const actions = Object.entries(object.actions).map(([name, action]) => [name, rewriteAction(action, toGitAddress)]);

    return { ...object, actions: Object.fromEntries(actions) };
  });

  return Buffer.from(JSON.stringify({ ...answer, objects }));
}
