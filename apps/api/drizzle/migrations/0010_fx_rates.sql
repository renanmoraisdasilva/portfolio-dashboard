ALTER TABLE `cash` ADD `fx_rate` real;--> statement-breakpoint
ALTER TABLE `cash` ADD `fx_source` text;--> statement-breakpoint
ALTER TABLE `interest` ADD `fx_rate` real;--> statement-breakpoint
ALTER TABLE `interest` ADD `fx_source` text;--> statement-breakpoint
ALTER TABLE `trades` ADD `fx_rate` real;--> statement-breakpoint
ALTER TABLE `trades` ADD `fx_source` text;