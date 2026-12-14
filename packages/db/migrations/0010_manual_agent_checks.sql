ALTER TABLE `agent_jobs` ADD `manual` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_jobs` ADD `manual_result` text;