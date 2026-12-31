CREATE TABLE IF NOT EXISTS public_forms (
  form_id TEXT NOT NULL, form_no INTEGER NOT NULL, site_id TEXT NOT NULL,
  epoch INTEGER NOT NULL, fields TEXT NOT NULL, contact TEXT NOT NULL,
  PRIMARY KEY (form_id, form_no));
