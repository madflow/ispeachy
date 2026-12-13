ALTER TABLE `monitors` ADD `push_status` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `monitors` ADD `push_latency` real;--> statement-breakpoint
ALTER TABLE `monitors` ADD `push_message` text DEFAULT 'Heartbeat received' NOT NULL;