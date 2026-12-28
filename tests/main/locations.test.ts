import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDatabaseIdentityPersistence } from '@mempengy/core/compute-store';
import { openAppDatabase } from '@mempengy/core/domains';
import { PersonIdentities, type IdentityPersistence } from '@mempengy/core/provisioning/identities';
import {
  checkLocations,
  IdentityMissing,
  isInside,
  mountedFor,
  overlaps,
  parseLocations,
  renderTemplate,
  templateNames,
  visibleLocations,
  type LocationConfig,
  type PersonIdentity
} from '@mempengy/core/provisioning/locations';
import { resolveSource, runAsOf, serviceFor } from '@mempengy/core/provisioning/mounts';
import { storageRegistry } from '@mempengy/core/storage';
import { parseBacking } from '@mempengy/server/hub/backing';
import { parseHubConfig } from '@mempengy/server/hub/config';

const ada: PersonIdentity = { groups: ['lab-members'], attributes: { username: 'ada', uid: 20001, gid: 20000 } };

const home: LocationConfig = {
  id: 'home',
  name: 'My home folder',
  path: '/homes/{identity.username}',
  access: 'read-write',
  visibleTo: [],
  delivery: ['mount'],
  isolation: 'scoped'
};
const datasets: LocationConfig = {
  id: 'datasets',
  name: 'Lab datasets',
  path: '/mnt/datasets',
  access: 'read-only',
  visibleTo: ['group:lab-members'],
  delivery: ['mount']
};

describe('templates', () => {
  it('fills in the person and the workspace, one safe path segment each', () => {
    assert.equal(renderTemplate('/homes/{identity.username}/pengy', { attributes: ada.attributes }), '/homes/ada/pengy');
    assert.equal(renderTemplate('{identity.uid}/{workspaceId}', { attributes: ada.attributes, workspaceId: 'w1' }), '20001/w1');
    assert.equal(renderTemplate('{workspaceId}', { attributes: {} }), 'default', 'the first workspace has no id');
  });

  it('refuses a value that could reach another directory, and says which value is missing', () => {
    for (const unsafe of ['a/b', '..', 'a..b', 'a\\b', 'a\0b', '.']) {
      assert.throws(() => renderTemplate('/homes/{identity.username}', { attributes: { username: unsafe } }), IdentityMissing, JSON.stringify(unsafe));
    }

    assert.throws(
      () => renderTemplate('/homes/{identity.username}', { attributes: {} }),
      (error) => error instanceof IdentityMissing && error.name === 'username' && /no username/.test(error.message)
    );
  });

  it('knows only identity values and the workspace, and rejects anything else when it is read', () => {
    assert.deepEqual(templateNames('/a/{identity.x}/{identity.y}/{workspaceId}'), { identity: ['x', 'y'], usesWorkspace: true });
    assert.throws(() => templateNames('/a/{projectId}'), /projectId/);
    assert.throws(() => templateNames('/a/{identity.}'), /Unknown placeholder/);
    assert.throws(() => templateNames('/a/{identity.x'), /Unbalanced/);
  });
});

describe('the locations list', () => {
  it('reads defaults and refuses what it does not understand', () => {
    const [read] = parseLocations([{ id: 'home', name: 'Home', path: '/homes/{identity.username}/' }]);
    assert.deepEqual(read, { id: 'home', name: 'Home', path: '/homes/{identity.username}', access: 'read-only', visibleTo: [], delivery: ['mount'] });
    assert.deepEqual(parseLocations(undefined), []);
    const bad = (entry: Record<string, unknown>) => parseLocations([{ id: 'x', name: 'X', path: '/x', ...entry }]);
    assert.throws(() => bad({ id: 'Home Dir' }), /id/);
    assert.throws(() => bad({ path: 'relative' }), /path/);
    assert.throws(() => bad({ path: '/a/../b' }), /path/);
    assert.throws(() => bad({ path: '/a/{workspaceId}' }), /workspaceId/);
    assert.throws(() => bad({ path: '/a/{who}' }), /Unknown placeholder/);
    assert.throws(() => bad({ access: 'sometimes' }), /access/);
    assert.throws(() => bad({ visibleTo: ['lab'] }), /visibleTo/);
    assert.throws(() => bad({ delivery: ['copy'] }), /delivery/);
    assert.throws(() => bad({ isolation: 'full' }), /isolation/);
  });

  it('is part of the Hub config', () => {
    const config = parseHubConfig(
      `version: 1
authenticators:
  alice:
    module: '@mempengy/authenticator-token'
    options: { token: { env: PATH } }
locations:
  - { id: home, name: Home, path: '/homes/{identity.username}', access: read-write, isolation: scoped }
compute:
  provisioner: kubernetes
  homeLocation: home
  minUid: 2000
  backing:
    home: { nfs: { server: nfs.example.org, path: /export/homes }, subPath: '{identity.username}' }
    workspace: { pvc: pengy-work, subPath: '{identity.username}/{workspaceId}' }
`,
      '/tmp'
    );
    assert.equal(config.locations[0]?.id, 'home');
    assert.equal(config.compute.homeLocation, 'home');
    assert.equal(config.compute.minUid, 2000);
    assert.deepEqual(config.compute.backing?.['home'], { nfs: { server: 'nfs.example.org', path: '/export/homes' }, subPath: '{identity.username}' });
    assert.equal(parseHubConfig('version: 1\nauthenticators:\n  a:\n    module: x\n', '/tmp').locations.length, 0);
  });

  it('refuses repeats, overlaps and a template that no sign-in can fill', () => {
    const known = new Set(['username']);
    checkLocations([home, datasets], known);
    assert.throws(() => checkLocations([home, home], known), /listed twice/);
    assert.throws(() => checkLocations([home, { ...datasets, id: 'inside', path: '/homes/ada/datasets' }], known), /overlap/);
    assert.throws(() => checkLocations([datasets, { ...datasets, id: 'datasets-2', path: '/mnt/datasets/more' }], known), /overlap/);
    assert.throws(() => checkLocations([home], new Set()), /no authenticator has an attribute/);
    assert.equal(overlaps('/homes/{identity.username}', '/homes/{identity.other}'), true, 'two per-person paths could be the same directory');
    assert.equal(overlaps('/homes/{identity.username}', '/shared'), false);
    assert.equal(isInside('/homes/ada/pengy', '/homes/ada'), true);
    assert.equal(isInside('/homes/adam', '/homes/ada'), false);
    assert.equal(isInside('/homes/ada/../adam', '/homes/ada'), false);
  });

  it('shows a person only what their groups allow, with their own paths', () => {
    assert.deepEqual(
      visibleLocations([home, datasets], []).map((location) => location.id),
      ['home']
    );
    assert.deepEqual(mountedFor([home, datasets], ada), [
      { id: 'home', name: 'My home folder', path: '/homes/ada', access: 'read-write' },
      { id: 'datasets', name: 'Lab datasets', path: '/mnt/datasets', access: 'read-only' }
    ]);
    assert.throws(() => mountedFor([home], { groups: [], attributes: {} }), IdentityMissing);
  });
});

describe('where the files are', () => {
  it('reads one source and a safe subdirectory, and refuses the rest', () => {
    assert.equal(parseBacking(undefined), undefined);
    assert.deepEqual(parseBacking({ a: { hostPath: '/srv/{identity.username}' } }), { a: { hostPath: '/srv/{identity.username}' } });
    assert.throws(() => parseBacking({ a: {} }), /exactly one/);
    assert.throws(() => parseBacking({ a: { pvc: 'x', hostPath: '/y' } }), /exactly one/);
    assert.throws(() => parseBacking({ a: { nfs: { server: 'bad host', path: '/x' } } }), /nfs/);
    assert.throws(() => parseBacking({ a: { nfs: { server: 'nfs', path: '/x/../y' } } }), /path/);
    assert.throws(() => parseBacking({ a: { pvc: 'Not_A_Name' } }), /pvc/);
    assert.throws(() => parseBacking({ a: { hostPath: '/x', subPath: '/abs' } }), /subPath/);
    assert.throws(() => parseBacking({ a: { hostPath: '/x', subPath: '../up' } }), /subPath/);
    assert.throws(() => parseBacking({ a: { hostPath: '/x', subPath: '{identity.x}/{nope}' } }), /Unknown placeholder/);
  });

  it('works out a source for one person and refuses when the sign-in did not give what it needs', () => {
    assert.deepEqual(resolveSource({ nfs: { server: 'nfs', path: '/export/homes' }, subPath: '{identity.username}' }, ada, 'w1'), {
      kind: 'nfs',
      server: 'nfs',
      path: '/export/homes/ada'
    });
    assert.deepEqual(resolveSource({ pvc: 'work', subPath: '{identity.username}/{workspaceId}' }, ada, 'w1'), {
      kind: 'pvc',
      claim: 'work',
      subPath: 'ada/w1'
    });
    assert.deepEqual(resolveSource({ hostPath: '/srv/{identity.username}' }, ada, 'w1'), { kind: 'hostPath', path: '/srv/ada' });
    assert.throws(
      () => resolveSource({ hostPath: '/srv/{identity.username}' }, undefined, 'w1'),
      (error) => (error as { code?: string }).code === 'invalid_identity' && /no username/.test((error as Error).message)
    );
  });

  it('says what it can deliver and whether that is per person', () => {
    const kinds = ['nfs', 'pvc'] as const;
    assert.deepEqual(serviceFor({ nfs: { server: 'n', path: '/h/{identity.username}' } }, kinds, home), {
      mount: true,
      stage: false,
      scoped: true,
      enforcesReadOnly: true
    });
    assert.equal(serviceFor({ nfs: { server: 'n', path: '/h' }, subPath: '{identity.username}' }, kinds, home).scoped, true);
    const shared = serviceFor({ nfs: { server: 'n', path: '/datasets' } }, kinds, datasets);
    assert.equal(shared.mount, true);
    assert.equal(shared.scoped, false);
    assert.match(shared.reason ?? '', /same directory for everyone/);
    assert.match(serviceFor(undefined, kinds, datasets).reason ?? '', /no entry for datasets/);
    assert.match(serviceFor({ hostPath: '/x' }, kinds, datasets).reason ?? '', /cannot attach a hostPath/);
  });
});

describe('the ids a computer runs as', () => {
  const identity = (attributes: PersonIdentity['attributes']) => ({ groups: [], attributes });

  it('takes the person’s own user and group id, and none when the sign-in has neither', () => {
    assert.deepEqual(runAsOf(ada, undefined), { uid: 20001, gid: 20000 });
    assert.equal(runAsOf(undefined, undefined), undefined);
    assert.equal(runAsOf(identity({ username: 'ada' }), undefined), undefined);
  });

  it('refuses one without the other, root, anything under the lowest allowed id, and anything that is not a whole number', () => {
    const refusal = (attributes: PersonIdentity['attributes'], minUid?: number) =>
      assert.throws(
        () => runAsOf(identity(attributes), minUid),
        (error) => (error as { code?: string }).code === 'invalid_identity',
        JSON.stringify(attributes)
      );
    refusal({ uid: 20001 });
    refusal({ gid: 20000 });
    refusal({ uid: 0, gid: 0 });
    refusal({ uid: 999, gid: 2000 });
    refusal({ uid: 2000, gid: 999 });
    refusal({ uid: 1500, gid: 1500 }, 2000);
    refusal({ uid: '1001', gid: 1001 });
    refusal({ uid: 1001.5, gid: 1001 });
    refusal({ uid: 3_000_000_000, gid: 1001 });
    assert.deepEqual(runAsOf(identity({ uid: 500, gid: 500 }), 100), { uid: 500, gid: 500 }, 'the administrator may lower it, never to root');
    assert.throws(() => runAsOf(identity({ uid: 0, gid: 0 }), 0));
  });
});

describe('what the sign-in said about each person', () => {
  it('writes only what changed, and prefers the shared copy when asked', async () => {
    const saved: string[] = [];
    let stored: PersonIdentity | undefined;
    const persistence: IdentityPersistence = {
      load: async () => stored,
      save: async (ownerId, identity) => {
        saved.push(ownerId);
        stored = identity;
      }
    };
    const identities = new PersonIdentities(persistence);
    identities.note('ldap:ada', ada);
    identities.note('ldap:ada', { groups: [...ada.groups], attributes: { gid: 20000, uid: 20001, username: 'ada' } });
    assert.deepEqual(saved, ['ldap:ada'], 'the same values in another order are not a change');
    assert.deepEqual(identities.peek('ldap:ada'), ada);
    identities.note('ldap:ada', { ...ada, attributes: { ...ada.attributes, uid: 20002 } });
    assert.equal(saved.length, 2);

    const elsewhere = new PersonIdentities(persistence);
    assert.equal(elsewhere.peek('ldap:ada'), undefined);
    const read = await elsewhere.get('ldap:ada');
    assert.equal(read?.attributes.uid, 20002, 'another server reads what was kept');
  });

  it('keeps them in the database, one row a person', async () => {
    const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    try {
      const persistence = createDatabaseIdentityPersistence(db);
      assert.equal(await persistence.load('ldap:ada'), undefined);
      await persistence.save('ldap:ada', ada);
      await persistence.save('ldap:ada', { groups: [], attributes: { uid: 9 } });
      await persistence.save('ldap:grace', ada);
      assert.deepEqual(await persistence.load('ldap:ada'), { groups: [], attributes: { uid: 9 } });
      assert.deepEqual(await persistence.load('ldap:grace'), ada);
    } finally {
      await db.destroy();
    }
  });
});
