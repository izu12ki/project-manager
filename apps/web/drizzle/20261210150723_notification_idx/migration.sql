DROP INDEX `notification_user_read_idx`;--> statement-breakpoint
DROP INDEX `notification_project_idx`;--> statement-breakpoint
CREATE INDEX `notification_project_idx` ON `notification` (`project_id`) WHERE "notification"."project_id" is not null;