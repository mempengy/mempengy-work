CREATE TABLE `artifact_blocks` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`artifact_id` integer NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	CONSTRAINT `fk_artifact_blocks_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `artifact_claims` ADD `block_id` integer DEFAULT -1 NOT NULL;--> statement-breakpoint
DROP INDEX `artifact_claims_part`;--> statement-breakpoint
CREATE INDEX `artifact_blocks_artifact` ON `artifact_blocks` (`artifact_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_claims_block` ON `artifact_claims` (`artifact_id`,`part`,`block_id`);