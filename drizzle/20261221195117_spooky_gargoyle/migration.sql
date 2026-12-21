CREATE TABLE `token_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` integer NOT NULL,
	`thread_id` text,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`input` integer NOT NULL,
	`output` integer NOT NULL,
	`cache_read` integer NOT NULL,
	`cache_write` integer NOT NULL,
	`reported` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `token_usage_at` ON `token_usage` (`at`);