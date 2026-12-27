import type { ProviderSummary } from './hub-auth';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] as string);

const STYLE = `body{font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:Canvas;color:CanvasText;color-scheme:light dark}
main{background:Field;padding:2rem;border-radius:12px;border:1px solid GrayText;width:min(24rem,90vw)}
h1{font-size:1.25rem;margin:0 0 1rem}a.button,button{display:block;width:100%;box-sizing:border-box;padding:.7rem 1rem;margin:.5rem 0;border-radius:8px;background:ButtonFace;color:ButtonText;border:1px solid ButtonBorder;font:inherit;text-align:center;text-decoration:none;cursor:pointer}
label{display:block;margin:.75rem 0 .25rem;font-size:.9rem}input{width:100%;box-sizing:border-box;padding:.6rem;border:1px solid GrayText;border-radius:8px;font:inherit;background:Field;color:FieldText}
p.error{color:Mark;background:MarkText;padding:.5rem;border-radius:6px;margin:0 0 1rem}`;

function layout(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

/** The page that lists the sign-in methods. Every value is escaped; a module never supplies HTML. */
export function renderProviderList(providers: ProviderSummary[], error?: string, returnTo = '/'): string {
  const suffix = returnTo === '/' ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
  const links = providers
    .map((provider) => `<a class="button" href="/auth/${encodeURIComponent(provider.id)}/start${escapeHtml(suffix)}">${escapeHtml(provider.displayName)}</a>`)
    .join('');

  return layout('Sign in', `<h1>Sign in</h1>${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}${links}`);
}

/** The form for a credentials sign-in, built from the module's `fields`, on the Hub's own origin. */
export function renderCredentialsForm(provider: ProviderSummary, csrfToken: string, error?: string, returnTo = '/'): string {
  const fields = (provider.fields ?? [])
    .map(
      (field) =>
        `<label for="f-${escapeHtml(field.name)}">${escapeHtml(field.label)}</label><input id="f-${escapeHtml(field.name)}" name="${escapeHtml(field.name)}" type="${field.secret ? 'password' : 'text'}" autocomplete="${field.secret ? 'current-password' : 'username'}" required>`
    )
    .join('');

  return layout(
    `Sign in with ${provider.displayName}`,
    `<h1>${escapeHtml(provider.displayName)}</h1>${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}<form method="post" action="/auth/${encodeURIComponent(provider.id)}/login"><input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}"><input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}">${fields}<button type="submit">Sign in</button></form>`
  );
}

export function renderError(message: string): string {
  return layout(
    'Sign-in problem',
    `<h1>Sign-in problem</h1><p class="error" role="alert">${escapeHtml(message)}</p><a class="button" href="/auth/login">Back</a>`
  );
}
