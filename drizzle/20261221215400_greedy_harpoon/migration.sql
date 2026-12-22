CREATE TABLE `huddle_inbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`recipient` text NOT NULL,
	`message_id` integer NOT NULL,
	`delivered` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_huddle_inbox_message_id_huddle_messages_id_fk` FOREIGN KEY (`message_id`) REFERENCES `huddle_messages`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `huddle_members` (
	`thread_id` text PRIMARY KEY,
	`huddle_id` text NOT NULL,
	`hat_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_huddle_members_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_huddle_members_huddle_id_huddles_id_fk` FOREIGN KEY (`huddle_id`) REFERENCES `huddles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `huddle_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`huddle_id` text NOT NULL,
	`from` text NOT NULL,
	`to` text,
	`root_id` integer,
	`artifact_id` integer,
	`quote` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`depth` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_huddle_messages_huddle_id_huddles_id_fk` FOREIGN KEY (`huddle_id`) REFERENCES `huddles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `huddles` (
	`id` text PRIMARY KEY,
	`thread_id` text NOT NULL,
	`status` text NOT NULL,
	`goal` text DEFAULT '' NOT NULL,
	`budget_tokens` integer NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`summary` text DEFAULT '' NOT NULL,
	CONSTRAINT `fk_huddles_thread_id_threads_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `huddle_inbox_recipient` ON `huddle_inbox` (`recipient`,`delivered`);