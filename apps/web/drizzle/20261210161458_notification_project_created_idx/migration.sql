DROP INDEX `notification_project_idx`;--> statement-breakpoint
CREATE INDEX `notification_project_idx` ON `notification` (`project_id`,`created_at`) WHERE "notification"."project_id" is not null;