-- A lock on a block names it by the old integer ID, which means nothing now: only the locks on a part that is no block are kept.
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
DROP TABLE `artifact_blocks`;