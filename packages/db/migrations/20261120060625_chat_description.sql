-- Preserve existing topic text when renaming the column.
ALTER TABLE chat RENAME COLUMN summary TO description;
