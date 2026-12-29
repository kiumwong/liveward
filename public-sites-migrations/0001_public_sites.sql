CREATE TABLE IF NOT EXISTS public_sites (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('live','revoked','blocked')),
  revision_id TEXT, html TEXT, fenced_from INTEGER,
  CHECK ((state = 'live' AND html IS NOT NULL) OR (state <> 'live' AND html IS NULL)));

CREATE TABLE IF NOT EXISTS static_deploy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL, lease_until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('idle','pending','deployed','unknown','failed')),
  deployed_generation INTEGER NOT NULL, fingerprint TEXT,
  deployed_at INTEGER, site_count INTEGER, version_id TEXT, manifest TEXT,
  prior_unknown INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO static_deploy (id, generation, lease_until, state, deployed_generation) VALUES (1, 0, 0, 'idle', 0);
CREATE TABLE IF NOT EXISTS static_assets (
  site_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS static_removals (
  site_id TEXT PRIMARY KEY, generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','verified')),
  epoch INTEGER NOT NULL DEFAULT 0);
-- Removal bookkeeping happens in the same statement as the cache change, so a
-- crash can't leave a removed site cached without a removal row, or a live
-- site with a stale removal row.
CREATE TRIGGER IF NOT EXISTS static_assets_removed AFTER DELETE ON static_assets BEGIN
  INSERT INTO static_removals (site_id, generation, state, epoch)
    SELECT OLD.site_id, generation, 'pending', OLD.epoch FROM static_deploy WHERE id = 1
    ON CONFLICT(site_id) DO UPDATE SET generation = excluded.generation, state = 'pending', epoch = excluded.epoch;
END;
CREATE TRIGGER IF NOT EXISTS static_assets_live_insert AFTER INSERT ON static_assets BEGIN
  DELETE FROM static_removals WHERE site_id = NEW.site_id;
END;
CREATE TRIGGER IF NOT EXISTS static_assets_live_update AFTER UPDATE ON static_assets BEGIN
  DELETE FROM static_removals WHERE site_id = NEW.site_id;
END;
CREATE TABLE IF NOT EXISTS static_audit (
  id INTEGER PRIMARY KEY CHECK (id = 1), deployed_generation INTEGER NOT NULL,
  manifest TEXT NOT NULL, cursor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS static_deploy_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, generation INTEGER NOT NULL,
  state TEXT NOT NULL, code TEXT, actor TEXT NOT NULL, version_id TEXT, manifest TEXT,
  site_count INTEGER, at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS static_deploy_log_no_update BEFORE UPDATE ON static_deploy_log
  BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER IF NOT EXISTS static_deploy_log_no_delete BEFORE DELETE ON static_deploy_log
  BEGIN SELECT RAISE(ABORT, 'append-only'); END;
