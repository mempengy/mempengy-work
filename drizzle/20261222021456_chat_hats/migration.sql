CREATE TABLE `chat_hats` (
	`id` text PRIMARY KEY,
	`thread_id` text NOT NULL,
	`name` text NOT NULL,
	`initials` text NOT NULL,
	`color` integer NOT NULL,
	`short` text DEFAULT '' NOT NULL,
	`prompt` text NOT NULL,
	`avatar` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_chat_hats_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `chat_hats_thread` ON `chat_hats` (`thread_id`);