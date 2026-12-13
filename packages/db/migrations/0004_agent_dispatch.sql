CREATE TABLE `agent_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`credential_hash` text NOT NULL,
	`monitor_id` text NOT NULL,
	`monitor_version` integer NOT NULL,
	`slot` integer NOT NULL,
	`lease` text NOT NULL,
	`expires_at` integer NOT NULL,
	`delivered_at` integer,
	`completion_token` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_jobs_agent_idx` ON `agent_jobs` (`agent_id`);--> statement-breakpoint
ALTER TABLE `agents` ADD `last_poll` integer;--> statement-breakpoint
ALTER TABLE `monitors` ADD `agent_id` text REFERENCES agents(id);