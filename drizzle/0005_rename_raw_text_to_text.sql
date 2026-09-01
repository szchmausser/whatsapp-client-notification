-- 0005: reconcile historical drift — migration 0002 added `raw_text`, but the
-- live production table was manually renamed to `text` (schema.ts already
-- matches live). This migration exists so fresh replays and the Laravel test
-- sandbox reproduce the REAL table shape. Do NOT run against the live
-- collector database (the column is already named `text` there).
ALTER TABLE `dispatch_notifications` RENAME COLUMN `raw_text` TO `text`;
