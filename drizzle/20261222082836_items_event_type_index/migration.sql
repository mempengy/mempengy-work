-- Start-up looks for runs that began and never ended with a scan of every logged event; this lets it go straight to the run_start ones.
CREATE INDEX IF NOT EXISTS `items_kind_type` ON `items` (`kind`, json_extract(`json`, '$.type'));
