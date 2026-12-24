CREATE TABLE `artifact_claim_waits` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`artifact_id` integer NOT NULL,
	`part` text NOT NULL,
	`block_id` integer DEFAULT -1 NOT NULL,
	`actor` text NOT NULL,
	CONSTRAINT `fk_artifact_claim_waits_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_claim_waits_place` ON `artifact_claim_waits` (`artifact_id`,`actor`,`part`,`block_id`);