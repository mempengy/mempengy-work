import './page-stub';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { browserApi } from '@mempengy/features/browser/window/api';
import { rendererFeatures } from '@mempengy/features/renderer';
import { routingOf } from '@mempengy/shared/place-rpc';
import { startFeatures } from '@mempengy/ui/contrib-host/registry';

describe('browserApi proxy and renderer startup', () => {
  it('exposes all routed and local methods without losing Proxy traps', () => {
    assert.equal(typeof browserApi.open, 'function');
    assert.equal(typeof browserApi.working, 'function');
    assert.equal(typeof browserApi.localWorking, 'function');
    assert.equal(typeof browserApi.bounds, 'function');
    assert.equal(typeof browserApi.navigate, 'function');
    assert.equal(typeof browserApi.close, 'function');
  });

  it('routes desktop-placed contrib channels as localOnly', () => {
    assert.equal(routingOf('contrib:computer:status')?.destination, 'localOnly');
    assert.equal(routingOf('contrib:computer:mode')?.destination, 'localOnly');
    assert.equal(routingOf('contrib:browser:open')?.destination, 'byId');
  });

  it('starts all renderer features cleanly without throwing', () => {
    assert.doesNotThrow(() => startFeatures(rendererFeatures));
  });
});
