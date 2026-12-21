ALTER TABLE `artifact_versions` ADD `actor` text DEFAULT 'persona' NOT NULL;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `actor` text DEFAULT 'persona' NOT NULL;