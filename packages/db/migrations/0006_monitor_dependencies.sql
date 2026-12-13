CREATE TABLE `monitor_dependencies` (
	`monitor_id` text NOT NULL,
	`parent_id` text NOT NULL,
	PRIMARY KEY(`monitor_id`, `parent_id`),
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `monitor_dependencies_parent_idx` ON `monitor_dependencies` (`parent_id`);
--> statement-breakpoint
CREATE TRIGGER monitor_dependencies_validate BEFORE INSERT ON monitor_dependencies
WHEN NEW.monitor_id=NEW.parent_id
 OR (SELECT COUNT(*) FROM monitor_dependencies WHERE monitor_id=NEW.monitor_id)>=10
 OR EXISTS(
   WITH RECURSIVE ancestors(id) AS (
     SELECT NEW.parent_id
     UNION SELECT d.parent_id FROM monitor_dependencies d JOIN ancestors a ON d.monitor_id=a.id
   ) SELECT 1 FROM ancestors WHERE id=NEW.monitor_id
 )
BEGIN
 SELECT RAISE(ABORT,'Invalid monitor dependencies');
END;
--> statement-breakpoint
CREATE TRIGGER monitor_dependencies_immutable BEFORE UPDATE ON monitor_dependencies
BEGIN
 SELECT RAISE(ABORT,'Invalid monitor dependencies');
END;