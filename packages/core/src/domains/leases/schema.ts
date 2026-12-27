import { col, defineSchema } from '../../storage';

export const schema = defineSchema({
  /**
   * Who is running a chat. A loop takes the lease when a run starts, renews it while the run goes on, and lets it go at the end. Each
   * taking raises `epoch`, and every write the run makes is checked against it, so a loop that was cut off from the database and then
   * came back cannot write over the one that took over.
   */
  run_leases: {
    columns: {
      thread_id: col.string(191, { primaryKey: true }),
      owner_id: col.string(191, { notNull: true, default: 'local' }),
      /** The process that holds it, or empty after it let go. */
      holder_id: col.string(191, { notNull: true, default: '' }),
      epoch: col.bigint({ notNull: true }),
      /** When it may be taken by another process, in ms since 1970. Zero once let go. */
      expires_at: col.bigint({ notNull: true })
    }
  }
});
