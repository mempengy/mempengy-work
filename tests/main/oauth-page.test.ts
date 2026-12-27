import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeOAuthThemeTokens, renderOAuthPage } from '@mempengy/core/oauth-page';

test('OAuth callback pages render in Node and use the injected theme CSS', () => {
  const success = renderOAuthPage('Connected <account>', 'You can close this window & return.', true);
  assert.match(success, /<title>Connected &lt;account&gt; · Mempengy Work<\/title>/);
  assert.match(success, /<h1>Connected &lt;account&gt;<\/h1>/);
  assert.match(success, /You can close this window &amp; return\./);
  assert.match(success, /class="badge ok"/);
  assert.match(success, /class="brand-mark"/);
  assert.match(success, /<span class="brand-name">Mempengy<\/span>/);

  const failure = renderOAuthPage('Could not connect "account"', "Try 'again'", false);
  assert.match(failure, /<title>Could not connect &quot;account&quot; · Mempengy Work<\/title>/);
  assert.match(failure, /Try &#39;again&#39;/);
  assert.match(failure, /class="badge err"/);

  initializeOAuthThemeTokens(':root { --oauth-test-token: #123456; }');
  const themed = renderOAuthPage('Connected', 'Done', true);
  assert.equal(themed.split('--oauth-test-token').length - 1, 1);
  assert.match(themed, /<style>\n:root \{ --oauth-test-token: #123456; \}/);
  assert.doesNotMatch(themed, /(?:src|href)\s*=\s*["']https?:/i);
});
