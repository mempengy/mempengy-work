-- Full-text index of artifacts: every title, and the text of documents and Office files (the other kinds hold code or JSON). The row id is the artifact id.
CREATE VIRTUAL TABLE IF NOT EXISTS `artifacts_fts` USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `artifacts_fts_ai` AFTER INSERT ON `artifacts` BEGIN
  INSERT INTO artifacts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'office') THEN NEW.markdown ELSE '' END);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `artifacts_fts_au` AFTER UPDATE OF title, markdown, kind ON `artifacts` WHEN (OLD.title IS NOT NEW.title OR OLD.markdown IS NOT NEW.markdown OR OLD.kind IS NOT NEW.kind) BEGIN
  DELETE FROM artifacts_fts WHERE rowid = OLD.id;
  INSERT INTO artifacts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'office') THEN NEW.markdown ELSE '' END);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `artifacts_fts_ad` AFTER DELETE ON `artifacts` BEGIN
  DELETE FROM artifacts_fts WHERE rowid = OLD.id;
END;
--> statement-breakpoint
INSERT INTO artifacts_fts (rowid, title, body)
  SELECT id, title, CASE WHEN kind IN ('doc', 'office') THEN markdown ELSE '' END FROM artifacts
  WHERE NOT EXISTS (SELECT 1 FROM artifacts_fts WHERE rowid = artifacts.id);
