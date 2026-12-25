-- Several versions of one picture, asked for together: they share a group and
-- are numbered from 1. At most one of a group is the one the user chose.
ALTER TABLE pictures ADD COLUMN group_id TEXT;
ALTER TABLE pictures ADD COLUMN version INTEGER;
ALTER TABLE pictures ADD COLUMN chosen INTEGER NOT NULL DEFAULT 0;
CREATE INDEX pictures_by_group ON pictures (group_id) WHERE group_id IS NOT NULL;
