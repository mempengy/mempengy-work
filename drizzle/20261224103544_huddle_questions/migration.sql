CREATE TABLE `huddle_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`huddle_id` text NOT NULL,
	`asked_by` text NOT NULL,
	`message_id` integer NOT NULL,
	`header` text DEFAULT '' NOT NULL,
	`question` text NOT NULL,
	`options` text NOT NULL,
	`recommendation` text DEFAULT '' NOT NULL,
	`why` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_huddle_questions_huddle_id_huddles_id_fk` FOREIGN KEY (`huddle_id`) REFERENCES `huddles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `huddle_members` ADD `assumptions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE INDEX `huddle_questions_huddle` ON `huddle_questions` (`huddle_id`,`status`);