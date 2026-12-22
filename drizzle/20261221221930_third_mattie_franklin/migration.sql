CREATE TABLE `hats` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`initials` text NOT NULL,
	`color` integer NOT NULL,
	`short` text DEFAULT '' NOT NULL,
	`prompt` text NOT NULL,
	`avatar` text,
	`model` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `huddle_teams` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`hat_ids` text NOT NULL,
	`created_at` integer NOT NULL
);
