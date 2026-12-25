DROP INDEX `chat_hats_thread`;--> statement-breakpoint
DROP INDEX `huddle_inbox_recipient`;--> statement-breakpoint
DROP INDEX `huddle_questions_huddle`;--> statement-breakpoint
DROP TABLE `chat_hats`;--> statement-breakpoint
DROP TABLE `hats`;--> statement-breakpoint
DROP TABLE `huddle_inbox`;--> statement-breakpoint
DROP TABLE `huddle_members`;--> statement-breakpoint
DROP TABLE `huddle_messages`;--> statement-breakpoint
DROP TABLE `huddle_questions`;--> statement-breakpoint
DROP TABLE `huddle_teams`;--> statement-breakpoint
DROP TABLE `huddles`;--> statement-breakpoint
ALTER TABLE `threads` DROP COLUMN `focus_hat_id`;