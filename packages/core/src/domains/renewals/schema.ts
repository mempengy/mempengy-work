import { col, defineSchema } from '../../storage';

/** Who is renewing a sign-in (docs/container-contract.md), so that two control-plane servers never use one refresh token twice. */
export const schema = defineSchema({
  renewal_locks: {
    columns: {
      owner_id: col.string(191, { notNull: true }),
      /** What is renewed: `provider:<id>` or `connector:<name>`. */
      name: col.string(191, { notNull: true }),
      holder: col.string(64, { notNull: true }),
      /** In ms since 1970. A holder that stopped is passed over after this. */
      expires_at: col.bigint({ notNull: true })
    },
    primaryKey: ['owner_id', 'name']
  }
});
