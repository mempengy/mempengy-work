CREATE TABLE `doc_block_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`version_id` integer NOT NULL,
	`block_id` text NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	`tight` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_doc_block_versions_version_id_artifact_versions_id_fk` FOREIGN KEY (`version_id`) REFERENCES `artifact_versions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `doc_blocks` (
	`id` text PRIMARY KEY,
	`artifact_id` integer NOT NULL,
	`position` text NOT NULL,
	`text` text NOT NULL,
	`tight` integer DEFAULT false NOT NULL,
	`changed_in` integer DEFAULT 1 NOT NULL,
	CONSTRAINT `fk_doc_blocks_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `doc_block_versions_version` ON `doc_block_versions` (`version_id`,`position`);--> statement-breakpoint
CREATE INDEX `doc_blocks_artifact` ON `doc_blocks` (`artifact_id`,`position`);