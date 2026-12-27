import { after } from 'node:test';
import { makeRemoteWorkspace } from '../support/workspace-suite';
import { defineToolsSuite } from '../support/tools-suite';

const remote = makeRemoteWorkspace();
after(() => remote.close());
defineToolsSuite('remote', remote.workspace.files);
