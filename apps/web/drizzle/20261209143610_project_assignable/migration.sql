CREATE TABLE `project_assignable` (
	`project_id` text PRIMARY KEY,
	`users` text NOT NULL,
	CONSTRAINT `fk_project_assignable_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
-- project_assignable は project_member・project・user のトリガーで作り直す（db/schema.ts の projectAssignable）。
-- どのトリガーも、対象のプロジェクトの候補（無効化されていない参加者 ∪ 無効化されていない管理者。
-- services/projects.ts の assignableUsersQuery と同じ）を元の表から丸ごと作り直す。足し引きはしない。
-- 先に今あるプロジェクトの分を入れてから、トリガーを作る
INSERT INTO `project_assignable` (`project_id`, `users`)
SELECT p.`id`, (
	SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
	FROM (
		SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
			WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
		UNION
		SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
	) c)
FROM `project` p WHERE 1
ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;--> statement-breakpoint
CREATE TRIGGER `project_assignable_member_insert` AFTER INSERT ON `project_member` BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE p.`id` = new.`project_id`
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;--> statement-breakpoint
CREATE TRIGGER `project_assignable_member_delete` AFTER DELETE ON `project_member` BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE p.`id` = old.`project_id`
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;--> statement-breakpoint
CREATE TRIGGER `project_assignable_project_insert` AFTER INSERT ON `project` BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE p.`id` = new.`id`
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;--> statement-breakpoint
-- 有効な管理者はすべてのプロジェクトの候補に入る
CREATE TRIGGER `project_assignable_user_insert` AFTER INSERT ON `user` WHEN new.`role` = 'admin' AND new.`disabled_at` IS NULL BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE 1
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;--> statement-breakpoint
-- 名前・ロール・無効化が変わったとき。前か後が管理者ならすべてのプロジェクト、それ以外は参加しているプロジェクト
CREATE TRIGGER `project_assignable_user_update` AFTER UPDATE OF `name`, `role`, `disabled_at` ON `user`
	WHEN old.`name` IS NOT new.`name` OR old.`role` IS NOT new.`role`
		OR (old.`disabled_at` IS NULL) IS NOT (new.`disabled_at` IS NULL)
BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE old.`role` = 'admin' OR new.`role` = 'admin'
			OR p.`id` IN (SELECT `project_id` FROM `project_member` WHERE `user_id` = new.`id`)
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;--> statement-breakpoint
CREATE TRIGGER `project_assignable_user_delete` AFTER DELETE ON `user` WHEN old.`role` = 'admin' BEGIN
	INSERT INTO `project_assignable` (`project_id`, `users`)
	SELECT p.`id`, (
		SELECT json_group_array(json_object('id', c.`id`, 'name', c.`name`) ORDER BY c.`name`, c.`id`)
		FROM (
			SELECT u.`id`, u.`name` FROM `project_member` m JOIN `user` u ON u.`id` = m.`user_id`
				WHERE m.`project_id` = p.`id` AND u.`disabled_at` IS NULL
			UNION
			SELECT u.`id`, u.`name` FROM `user` u WHERE u.`role` = 'admin' AND u.`disabled_at` IS NULL
		) c)
	FROM `project` p WHERE 1
	ON CONFLICT (`project_id`) DO UPDATE SET `users` = excluded.`users`;
END;
