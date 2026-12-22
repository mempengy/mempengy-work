ALTER TABLE `artifacts` ADD `created_at` integer;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `author` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `author_name` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `editor` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `editor_name` text;--> statement-breakpoint
-- Fill in what older artifacts can still say. The creation time was never stored, so it is known only for those never changed since.
UPDATE artifacts SET created_at = updated_at WHERE version = 1 AND NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.doc_id = artifacts.id);--> statement-breakpoint
-- The author is whoever made version 1; left empty when that version is gone from the history. 'agent' is the old name for the persona.
UPDATE artifacts SET author = COALESCE((SELECT actor FROM artifact_versions v WHERE v.doc_id = artifacts.id AND v.version = 1 ORDER BY v.id LIMIT 1), CASE WHEN version = 1 AND NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.doc_id = artifacts.id) THEN actor END);--> statement-breakpoint
UPDATE artifacts SET author = 'persona' WHERE author = 'agent';--> statement-breakpoint
UPDATE artifacts SET author_name = (SELECT name FROM huddle_members m WHERE 'member:' || m.thread_id = artifacts.author), editor_name = (SELECT name FROM huddle_members m WHERE 'member:' || m.thread_id = artifacts.actor);
