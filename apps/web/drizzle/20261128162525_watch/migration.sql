CREATE TABLE `watch` (
	`user_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`unread` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `watch_pk` PRIMARY KEY(`user_id`, `issue_id`),
	CONSTRAINT `fk_watch_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_watch_issue_id_issue_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issue`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `watch_issue_idx` ON `watch` (`issue_id`);--> statement-breakpoint
CREATE INDEX `watch_unread_idx` ON `watch` (`user_id`) WHERE "watch"."unread" = 1;--> statement-breakpoint
-- watch.unread は issue のトリガーで立てる（db/schema.ts の watch）。同じ列の中の並べ替え（position だけの変更）では立てない
CREATE TRIGGER `watch_unread` AFTER UPDATE ON `issue`
	WHEN old.`position` IS new.`position` OR old.`status` IS NOT new.`status`
BEGIN
	UPDATE `watch` SET `unread` = 1 WHERE `issue_id` = new.`id` AND `unread` = 0;
END;
