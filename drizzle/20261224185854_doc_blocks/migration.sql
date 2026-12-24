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
ALTER TABLE `artifacts` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `comments` ADD `block_ids` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `block_text` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_artifact_claim_waits` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`artifact_id` integer NOT NULL,
	`part` text NOT NULL,
	`block_id` text DEFAULT '' NOT NULL,
	`actor` text NOT NULL,
	CONSTRAINT `fk_artifact_claim_waits_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_artifact_claim_waits`(`id`, `artifact_id`, `part`, `block_id`, `actor`) SELECT `id`, `artifact_id`, `part`, '', `actor` FROM `artifact_claim_waits` WHERE `block_id` < 0;--> statement-breakpoint
DROP TABLE `artifact_claim_waits`;--> statement-breakpoint
ALTER TABLE `__new_artifact_claim_waits` RENAME TO `artifact_claim_waits`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_artifact_claims` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`artifact_id` integer NOT NULL,
	`part` text NOT NULL,
	`block_id` text DEFAULT '' NOT NULL,
	`actor` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_artifact_claims_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_artifact_claims`(`id`, `artifact_id`, `part`, `block_id`, `actor`, `expires_at`) SELECT `id`, `artifact_id`, `part`, '', `actor`, `expires_at` FROM `artifact_claims` WHERE `block_id` < 0;--> statement-breakpoint
DROP TABLE `artifact_claims`;--> statement-breakpoint
ALTER TABLE `__new_artifact_claims` RENAME TO `artifact_claims`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
DROP INDEX `artifact_blocks_artifact`;--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_claim_waits_place` ON `artifact_claim_waits` (`artifact_id`,`actor`,`part`,`block_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_claims_block` ON `artifact_claims` (`artifact_id`,`part`,`block_id`);--> statement-breakpoint
CREATE INDEX `doc_block_versions_version` ON `doc_block_versions` (`version_id`,`position`);--> statement-breakpoint
CREATE INDEX `doc_blocks_artifact` ON `doc_blocks` (`artifact_id`,`position`);--> statement-breakpoint
DROP TABLE `artifact_blocks`;