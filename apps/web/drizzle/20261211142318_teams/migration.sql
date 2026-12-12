CREATE TABLE `invitation_team` (
	`invitation_id` text NOT NULL,
	`team_id` text NOT NULL,
	CONSTRAINT `invitation_team_pk` PRIMARY KEY(`invitation_id`, `team_id`),
	CONSTRAINT `fk_invitation_team_invitation_id_invitation_id_fk` FOREIGN KEY (`invitation_id`) REFERENCES `invitation`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_invitation_team_team_id_team_id_fk` FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `project_team` (
	`project_id` text NOT NULL,
	`team_id` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `project_team_pk` PRIMARY KEY(`project_id`, `team_id`),
	CONSTRAINT `fk_project_team_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_project_team_team_id_team_id_fk` FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `team` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `team_member` (
	`team_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `team_member_pk` PRIMARY KEY(`team_id`, `user_id`),
	CONSTRAINT `fk_team_member_team_id_team_id_fk` FOREIGN KEY (`team_id`) REFERENCES `team`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_team_member_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
ALTER TABLE `project_member` ADD `direct` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX `invitation_team_team_idx` ON `invitation_team` (`team_id`);--> statement-breakpoint
CREATE INDEX `project_team_team_idx` ON `project_team` (`team_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `team_name_uq` ON `team` (`name`);--> statement-breakpoint
CREATE INDEX `team_member_user_idx` ON `team_member` (`user_id`);--> statement-breakpoint
-- プロジェクトから外れた人（管理者は全プロジェクトの担当者候補のままなので除く）を、そのプロジェクトの課題の担当から外す。
-- その人の担当だけを issue_assignee（user_id 先頭の主キー）から引く。どの経路で行が消えても外れる
-- project_id の前の + は、SQLite にプロジェクトの索引を選ばせないため（選ぶとそのプロジェクトの全課題を読む）
CREATE TRIGGER `project_member_unassign` AFTER DELETE ON `project_member`
	WHEN (SELECT `role` FROM `user` WHERE `id` = old.`user_id`) IS NOT 'admin'
BEGIN
	UPDATE `issue` SET
		`assignee_ids` = (SELECT json_group_array(`value`) FROM json_each(`issue`.`assignee_ids`) WHERE `value` != old.`user_id`),
		`updated_at` = cast(unixepoch('subsecond') * 1000 as integer)
	WHERE `id` IN (SELECT `issue_id` FROM `issue_assignee` WHERE `user_id` = old.`user_id`)
		AND +`project_id` = old.`project_id`;
END;
