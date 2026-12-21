CREATE TABLE `artifact_claims` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`artifact_id` integer NOT NULL,
	`part` text NOT NULL,
	`actor` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_artifact_claims_artifact_id_artifacts_id_fk` FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_claims_part` ON `artifact_claims` (`artifact_id`,`part`);