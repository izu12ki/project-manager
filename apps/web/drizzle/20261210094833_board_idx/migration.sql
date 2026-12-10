DROP INDEX `issue_board_idx`;--> statement-breakpoint
CREATE INDEX `issue_board_idx` ON `issue` (`project_id`,`status`,`position`,`number`,`deleted_at`);