CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`enrollment_hash` text,
	`enrollment_expires_at` integer,
	`credential_hash` text,
	`capabilities` text NOT NULL,
	`version` text,
	`created_at` integer NOT NULL,
	`enrolled_at` integer,
	`last_seen` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_enrollment_hash_unique` ON `agents` (`enrollment_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `agents_credential_hash_unique` ON `agents` (`credential_hash`);