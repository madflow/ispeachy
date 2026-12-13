CREATE TABLE `daily` (
	`monitor_id` text NOT NULL,
	`day` integer NOT NULL,
	`up` integer NOT NULL,
	`down` integer NOT NULL,
	PRIMARY KEY(`monitor_id`, `day`),
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
