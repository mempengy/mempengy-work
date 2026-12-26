CREATE INDEX `threads_updated` ON `threads` (`updated_at`);
--> statement-breakpoint
-- Index existing titles and keep the index in sync for changes and imports.
CREATE VIRTUAL TABLE thread_titles USING fts5(title, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
--> statement-breakpoint
INSERT INTO thread_titles(rowid, title, thread_id) SELECT rowid, title, id FROM threads;
--> statement-breakpoint
CREATE TRIGGER thread_titles_insert AFTER INSERT ON threads BEGIN
  INSERT INTO thread_titles(rowid, title, thread_id) VALUES (NEW.rowid, NEW.title, NEW.id);
END;
--> statement-breakpoint
CREATE TRIGGER thread_titles_delete AFTER DELETE ON threads BEGIN
  DELETE FROM thread_titles WHERE rowid = OLD.rowid;
END;
--> statement-breakpoint
CREATE TRIGGER thread_titles_update AFTER UPDATE OF title ON threads BEGIN
  UPDATE thread_titles SET title = NEW.title WHERE rowid = NEW.rowid;
END;
