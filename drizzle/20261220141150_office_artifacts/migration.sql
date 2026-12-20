ALTER TABLE `artifact_versions` ADD `bytes` blob;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `bytes` blob;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `format` text;