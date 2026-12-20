-- Baseline. Written with IF NOT EXISTS so databases made before Drizzle (see migrations.ts) adopt it without changes.
CREATE TABLE IF NOT EXISTS `artifact_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`doc_id` integer NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`markdown` text NOT NULL,
	`at` integer NOT NULL,
	CONSTRAINT `fk_artifact_versions_doc_id_artifacts_id_fk` FOREIGN KEY (`doc_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `artifacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`thread_id` text NOT NULL,
	`title` text NOT NULL,
	`markdown` text NOT NULL,
	`version` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`user_edited` integer DEFAULT 0 NOT NULL,
	`kind` text DEFAULT 'doc' NOT NULL,
	CONSTRAINT `fk_artifacts_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `comments` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`thread_id` text NOT NULL,
	`parent_id` integer,
	`quote` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`author` text NOT NULL,
	`resolved` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`doc_id` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `fk_comments_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_comments_parent_id_comments_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `comments`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `items` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`thread_id` text NOT NULL,
	`kind` text NOT NULL,
	`json` text NOT NULL,
	`at` integer NOT NULL,
	CONSTRAINT `fk_items_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `lg_checkpoints` (
	`thread` text NOT NULL,
	`ns` text NOT NULL,
	`id` text NOT NULL,
	`checkpoint` blob NOT NULL,
	`metadata` blob NOT NULL,
	`parent` text,
	CONSTRAINT `lg_checkpoints_pk` PRIMARY KEY(`thread`, `ns`, `id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `lg_writes` (
	`thread` text NOT NULL,
	`ns` text NOT NULL,
	`checkpoint_id` text NOT NULL,
	`task_id` text NOT NULL,
	`idx` integer NOT NULL,
	`channel` text NOT NULL,
	`value` blob NOT NULL,
	`path` text NOT NULL,
	CONSTRAINT `lg_writes_pk` PRIMARY KEY(`thread`, `ns`, `checkpoint_id`, `task_id`, `idx`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `projects` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`folder_path` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_projects_workspace_id_workspaces_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `side_chats` (
	`thread_id` text PRIMARY KEY,
	`source_type` text NOT NULL,
	`source_label` text NOT NULL,
	`quote` text NOT NULL,
	CONSTRAINT `fk_side_chats_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `thread_meta` (
	`thread_id` text PRIMARY KEY,
	`queue` text,
	`usage` text,
	CONSTRAINT `fk_thread_meta_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `threads` (
	`id` text PRIMARY KEY,
	`title` text NOT NULL,
	`workspace` text,
	`model` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`project_id` text,
	`parent_thread_id` text,
	`workspace_id` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workspaces` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `artifact_versions_doc` ON `artifact_versions` (`doc_id`,`id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `artifacts_thread` ON `artifacts` (`thread_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `comments_thread` ON `comments` (`thread_id`,`id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `items_thread` ON `items` (`thread_id`,`id`);