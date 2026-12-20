-- Full-text index of what people say and what the agent answers (not tool calls or reasoning). The row id is the item id.
CREATE VIRTUAL TABLE IF NOT EXISTS `items_fts` USING fts5(text, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `items_fts_ai` AFTER INSERT ON `items` WHEN (NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0)) BEGIN
  INSERT INTO items_fts (rowid, text, thread_id) VALUES (NEW.id, json_extract(NEW.json, '$.text'), NEW.thread_id);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `items_fts_ad` AFTER DELETE ON `items` BEGIN
  DELETE FROM items_fts WHERE rowid = OLD.id;
END;
--> statement-breakpoint
INSERT INTO items_fts (rowid, text, thread_id)
  SELECT id, json_extract(json, '$.text'), thread_id FROM items AS NEW
  WHERE (NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0)) AND json_extract(NEW.json, '$.text') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM items_fts WHERE rowid = NEW.id);
