// The operations only containers ask (`ContainerData`), named once like the core's own. Both sides of the contract import this: the
// control plane checks a request against it and the container builds its client from it.
import { z } from 'zod';
import { read, write, type OperationTable } from '../data/operation-table';
import { NAME as PLUGIN_NAME } from '../plugins/catalog';
import { ARCHIVE_LIMITS, SAVED_PART_NAME, type ContainerData } from './protocol';

/** Base64 makes an archive a third longer on the wire. */
const ARCHIVE_LENGTH = Math.ceil(ARCHIVE_LIMITS.bytes * 1.5);

const id = z.string().min(1).max(200);
/** A skill's folder name: never a path. */
const skillName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/);
const folder = z.string().min(1).max(1000);
const part = z.strictObject({ part: z.string().regex(SAVED_PART_NAME), bytes: z.number().int().nonnegative() });
const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength <= ARCHIVE_LIMITS.bytes);
const marketplaceName = z.string().regex(PLUGIN_NAME);
const pluginFolder = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,129}$/);
const repos = z
  .array(
    z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/)
  )
  .max(100);
const version = z.string().regex(SAVED_PART_NAME);

const documentName = z.string().regex(/^[A-Za-z0-9%_][A-Za-z0-9%._-]{0,200}\.json$/);
const key = z.string().min(1).max(200);
const entry = z.looseObject({ id: z.number().int() });
const documentChanges = z
  .array(
    z.union([
      z.strictObject({ type: z.literal('set'), key, value: z.json() }),
      z.strictObject({ type: z.literal('delete'), key }),
      z.strictObject({ type: z.enum(['addEntry', 'putEntry']), key, entry }),
      z.strictObject({ type: z.literal('removeEntry'), key, id: z.number().int() }),
      z.strictObject({ type: z.literal('clear') })
    ])
  )
  .max(1000);
const connectorName = z.string().regex(/^[A-Za-z0-9-]{1,32}$/);
const connector = z.union([
  z.strictObject({ url: z.url({ protocol: /^https?$/ }).max(2000) }),
  z.strictObject({ command: z.string().min(1).max(1000), args: z.array(z.string().max(10_000)).max(100) })
]);

const savedWork = z.strictObject({
  folder,
  remoteUrl: z.string().max(10_000),
  branch: z.string().max(1000),
  head: z.string().max(100),
  bundle: part,
  files: part
});

export const CONTAINER_OPERATIONS: OperationTable<ContainerData> = {
  'setup.read': read(z.tuple([])),
  'setup.putSkill': write(z.tuple([skillName, bytes]), ARCHIVE_LENGTH),
  'setup.removeSkill': write(z.tuple([skillName])),
  'setup.putGithubSkill': write(z.tuple([skillName, bytes]), ARCHIVE_LENGTH),
  'setup.removeGithubSkill': write(z.tuple([skillName])),
  'setup.putPlugin': write(z.tuple([pluginFolder, bytes]), ARCHIVE_LENGTH),
  'setup.removePlugin': write(z.tuple([pluginFolder])),
  'setup.putMarketplace': write(z.tuple([marketplaceName, bytes]), ARCHIVE_LENGTH),
  'setup.removeMarketplace': write(z.tuple([marketplaceName])),
  'setup.setBuiltinMarketplaces': write(z.tuple([repos])),
  'setup.changeDocument': write(z.tuple([documentName, documentChanges]), 2_000_000),
  'setup.setSkillEnabled': write(z.tuple([z.string().min(1).max(300), z.boolean()])),
  'setup.setPluginEnabled': write(z.tuple([pluginFolder, z.boolean()])),
  'setup.addConnector': write(z.tuple([connectorName, connector])),
  'setup.removeConnector': write(z.tuple([connectorName])),
  'savedWork.list': read(z.tuple([id])),
  'savedWork.commit': write(z.tuple([id, savedWork, version.nullable()])),
  'savedWork.clear': write(z.tuple([id, folder, version]))
};
