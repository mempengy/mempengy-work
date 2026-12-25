import type { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';

const instances = new WeakMap<DatabaseSync, ReturnType<typeof create>>();
const create = (db: DatabaseSync) => drizzle({ client: db });

/** The query builder for the huddle's database, one per connection. The tables are in `./schema`. */
export const huddleOrm = (db: DatabaseSync) => {
  let instance = instances.get(db);
  if (!instance) {
    instances.set(db, (instance = create(db)));
  }

  return instance;
};
