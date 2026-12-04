CREATE TABLE `instance_setting` (
	`id` integer PRIMARY KEY,
	`api_min_role` text DEFAULT 'guest' NOT NULL,
	`export_min_role` text DEFAULT 'member' NOT NULL,
	`bulk_edit_min_role` text DEFAULT 'guest' NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
