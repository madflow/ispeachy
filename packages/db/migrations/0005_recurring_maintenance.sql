CREATE TABLE `__new_maintenance` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`starts_at` integer,
	`ends_at` integer,
	`monitor_ids` text NOT NULL,
	`recurrence` text,
	`enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_maintenance`("id", "title", "starts_at", "ends_at", "monitor_ids", "recurrence", "enabled") SELECT "id", "title", "starts_at", "ends_at", "monitor_ids", NULL, 1 FROM `maintenance`;--> statement-breakpoint
DROP TABLE `maintenance`;--> statement-breakpoint
ALTER TABLE `__new_maintenance` RENAME TO `maintenance`;