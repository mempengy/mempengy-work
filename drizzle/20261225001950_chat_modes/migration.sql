CREATE TABLE `chat_modes` (
	`thread_id` text NOT NULL,
	`feature` text NOT NULL,
	CONSTRAINT `chat_modes_pk` PRIMARY KEY(`thread_id`, `feature`),
	CONSTRAINT `fk_chat_modes_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `threads` DROP COLUMN `huddle`;