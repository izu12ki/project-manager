CREATE TABLE `user_unread` (
	`user_id` text PRIMARY KEY,
	`notifications` integer DEFAULT 0 NOT NULL,
	`watching` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `fk_user_unread_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `notification_user_issue_unread_idx` ON `notification` (`user_id`,`issue_id`) WHERE "notification"."read_at" is null;--> statement-breakpoint
CREATE INDEX `user_admin_idx` ON `user` (`id`) WHERE "user"."role" = 'admin';--> statement-breakpoint
-- user_unread は notification・watch のトリガーで足し引きする（db/schema.ts の userUnread）。
-- 先に、見えない未読（今の通知の一覧・ウォッチ中の一覧に出ないもの）を片付けてから数を入れ、最後にトリガーを作る
-- （片付けをトリガーの後にすると、片付けの UPDATE・DELETE が数を動かす）。
-- 見えない未読の通知を既読にする。管理者は自分宛てすべてが見え、ほかは課題のプロジェクトか、まとめ通知のプロジェクトに参加しているものだけが見える
UPDATE `notification` SET `read_at` = cast(unixepoch('subsecond') * 1000 as integer)
WHERE `read_at` IS NULL
	AND (SELECT `role` FROM `user` WHERE `id` = `notification`.`user_id`) IS NOT 'admin'
	AND NOT EXISTS (SELECT 1 FROM `project_member` m WHERE m.`user_id` = `notification`.`user_id`
		AND m.`project_id` IN (`notification`.`project_id`, (SELECT `project_id` FROM `issue` WHERE `id` = `notification`.`issue_id`)));--> statement-breakpoint
-- 見えない課題のウォッチを外す（管理者以外で、課題のプロジェクトに参加していないもの）
DELETE FROM `watch`
WHERE (SELECT `role` FROM `user` WHERE `id` = `watch`.`user_id`) IS NOT 'admin'
	AND NOT EXISTS (SELECT 1 FROM `issue` i JOIN `project_member` m ON m.`project_id` = i.`project_id` AND m.`user_id` = `watch`.`user_id`
		WHERE i.`id` = `watch`.`issue_id`);--> statement-breakpoint
-- 削除した課題・アーカイブしたプロジェクトの課題のウォッチの未読を外す
UPDATE `watch` SET `unread` = 0
WHERE `unread` = 1 AND EXISTS (SELECT 1 FROM `issue` i JOIN `project` p ON p.`id` = i.`project_id`
	WHERE i.`id` = `watch`.`issue_id` AND (i.`deleted_at` IS NOT NULL OR p.`archived_at` IS NOT NULL));--> statement-breakpoint
INSERT INTO `user_unread` (`user_id`, `notifications`, `watching`)
	SELECT u.`id`,
		(SELECT count(*) FROM `notification` n WHERE n.`user_id` = u.`id` AND n.`read_at` IS NULL),
		(SELECT count(*) FROM `watch` w WHERE w.`user_id` = u.`id` AND w.`unread` = 1)
	FROM `user` u;--> statement-breakpoint
CREATE TRIGGER `user_unread_notification_insert` AFTER INSERT ON `notification` WHEN new.`read_at` IS NULL BEGIN
	INSERT INTO `user_unread` (`user_id`, `notifications`, `watching`) VALUES (new.`user_id`, 1, 0)
		ON CONFLICT (`user_id`) DO UPDATE SET `notifications` = `notifications` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `user_unread_notification_read` AFTER UPDATE OF `read_at` ON `notification`
	WHEN (old.`read_at` IS NULL) IS NOT (new.`read_at` IS NULL)
BEGIN
	INSERT INTO `user_unread` (`user_id`, `notifications`, `watching`)
		VALUES (new.`user_id`, CASE WHEN new.`read_at` IS NULL THEN 1 ELSE -1 END, 0)
		ON CONFLICT (`user_id`) DO UPDATE SET `notifications` = `notifications` + excluded.`notifications`;
END;--> statement-breakpoint
CREATE TRIGGER `user_unread_notification_delete` AFTER DELETE ON `notification` WHEN old.`read_at` IS NULL BEGIN
	UPDATE `user_unread` SET `notifications` = `notifications` - 1 WHERE `user_id` = old.`user_id`;
END;--> statement-breakpoint
CREATE TRIGGER `user_unread_watch_insert` AFTER INSERT ON `watch` WHEN new.`unread` = 1 BEGIN
	INSERT INTO `user_unread` (`user_id`, `notifications`, `watching`) VALUES (new.`user_id`, 0, 1)
		ON CONFLICT (`user_id`) DO UPDATE SET `watching` = `watching` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `user_unread_watch_unread` AFTER UPDATE OF `unread` ON `watch` WHEN old.`unread` IS NOT new.`unread` BEGIN
	INSERT INTO `user_unread` (`user_id`, `notifications`, `watching`)
		VALUES (new.`user_id`, 0, CASE WHEN new.`unread` = 1 THEN 1 ELSE -1 END)
		ON CONFLICT (`user_id`) DO UPDATE SET `watching` = `watching` + excluded.`watching`;
END;--> statement-breakpoint
CREATE TRIGGER `user_unread_watch_delete` AFTER DELETE ON `watch` WHEN old.`unread` = 1 BEGIN
	UPDATE `user_unread` SET `watching` = `watching` - 1 WHERE `user_id` = old.`user_id`;
END;--> statement-breakpoint
-- プロジェクトから外れた人（管理者はすべて見えるので除く）の、そのプロジェクトの未読の通知を既読にし、ウォッチを外す。
-- その人の未読・ウォッチだけを読む（notification_user_read_idx・watch の主キー）
CREATE TRIGGER `unread_member_removed` AFTER DELETE ON `project_member`
	WHEN (SELECT `role` FROM `user` WHERE `id` = old.`user_id`) IS NOT 'admin'
BEGIN
	UPDATE `notification` SET `read_at` = cast(unixepoch('subsecond') * 1000 as integer)
	WHERE `user_id` = old.`user_id` AND `read_at` IS NULL
		AND (`project_id` = old.`project_id`
			OR (SELECT `project_id` FROM `issue` WHERE `id` = `notification`.`issue_id`) = old.`project_id`);
	DELETE FROM `watch`
	WHERE `user_id` = old.`user_id`
		AND (SELECT `project_id` FROM `issue` WHERE `id` = `watch`.`issue_id`) = old.`project_id`;
END;--> statement-breakpoint
-- 管理者でなくなった人の、参加していないプロジェクトの未読の通知を既読にし、ウォッチを外す
CREATE TRIGGER `unread_admin_demoted` AFTER UPDATE OF `role` ON `user`
	WHEN old.`role` = 'admin' AND new.`role` IS NOT 'admin'
BEGIN
	UPDATE `notification` SET `read_at` = cast(unixepoch('subsecond') * 1000 as integer)
	WHERE `user_id` = new.`id` AND `read_at` IS NULL
		AND NOT EXISTS (SELECT 1 FROM `project_member` m WHERE m.`user_id` = new.`id`
			AND m.`project_id` IN (`notification`.`project_id`, (SELECT `project_id` FROM `issue` WHERE `id` = `notification`.`issue_id`)));
	DELETE FROM `watch`
	WHERE `user_id` = new.`id`
		AND NOT EXISTS (SELECT 1 FROM `issue` i JOIN `project_member` m ON m.`project_id` = i.`project_id` AND m.`user_id` = new.`id`
			WHERE i.`id` = `watch`.`issue_id`);
END;--> statement-breakpoint
-- 削除した課題のウォッチの未読を外す（削除した課題は更新できないので、また未読になることはない）
CREATE TRIGGER `unread_issue_deleted` AFTER UPDATE OF `deleted_at` ON `issue`
	WHEN old.`deleted_at` IS NULL AND new.`deleted_at` IS NOT NULL
BEGIN
	UPDATE `watch` SET `unread` = 0 WHERE `issue_id` = new.`id` AND `unread` = 1;
END;--> statement-breakpoint
-- アーカイブしたプロジェクトの課題のウォッチの未読を外す（アーカイブしたプロジェクトの課題は更新できない）
CREATE TRIGGER `unread_project_archived` AFTER UPDATE OF `archived_at` ON `project`
	WHEN old.`archived_at` IS NULL AND new.`archived_at` IS NOT NULL
BEGIN
	UPDATE `watch` SET `unread` = 0
	WHERE `unread` = 1 AND `issue_id` IN (SELECT `id` FROM `issue` WHERE `project_id` = new.`id`);
END;--> statement-breakpoint
-- 削除した課題・アーカイブしたプロジェクトの課題ではウォッチを未読にしない。削除の UPDATE は unread_issue_deleted との
-- 実行順に頼らないため。アーカイブしたプロジェクトの課題も、参加者を外すと担当者の列が書き換わる（見えない未読を作らない）
DROP TRIGGER `watch_unread`;--> statement-breakpoint
CREATE TRIGGER `watch_unread` AFTER UPDATE ON `issue`
	WHEN new.`deleted_at` IS NULL AND (old.`position` IS new.`position` OR old.`status` IS NOT new.`status`)
		AND (SELECT `archived_at` FROM `project` WHERE `id` = new.`project_id`) IS NULL
BEGIN
	UPDATE `watch` SET `unread` = 1 WHERE `issue_id` = new.`id` AND `unread` = 0;
END;
