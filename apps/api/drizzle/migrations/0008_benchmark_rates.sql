CREATE TABLE `benchmark_rates` (
	`series` text NOT NULL,
	`date` text NOT NULL,
	`rate` real NOT NULL,
	`fetched_at` integer NOT NULL,
	PRIMARY KEY(`series`, `date`)
);
