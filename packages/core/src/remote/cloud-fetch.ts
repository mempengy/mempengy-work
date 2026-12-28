/** `fetch` for a cloud: a network failure becomes a sentence a person can read, not the runtime's "fetch failed". */
export async function cloudFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error(`${hostOf(url)} took too long to answer. Check your connection and try again.`, { cause: e });
    }

    // Anything that is not a network failure (a redirect refused, a bad request) keeps its own words.
    if (e instanceof TypeError && e.message === 'fetch failed') {
      throw new Error(`Can't reach ${hostOf(url)}. It may be offline, or your connection is down.`, { cause: e });
    }

    throw e;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
