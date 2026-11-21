-- Older errors saved the message in both output and error_text; keep error_text
UPDATE "part" SET "output" = NULL
WHERE "type" = 'tool' AND "error_text" IS NOT NULL;
-- Older tool calls saved before their result have neither; record that
UPDATE "part" SET "error_text" = 'No result was recorded for this tool call.'
WHERE "type" = 'tool' AND "output" IS NULL AND "error_text" IS NULL;
-- Modify "part" table
ALTER TABLE "part" DROP CONSTRAINT "part_tool_check", ADD CONSTRAINT "part_tool_check" CHECK (
CASE
    WHEN (type = 'tool'::part_type) THEN ((tool_name IS NOT NULL) AND (tool_call_id IS NOT NULL) AND ((output IS NULL) <> (error_text IS NULL)))
    ELSE ((tool_name IS NULL) AND (tool_call_id IS NULL) AND (input IS NULL) AND (output IS NULL) AND (error_text IS NULL))
END), DROP COLUMN "state";
-- Drop enum type "tool_state"
DROP TYPE "tool_state";
-- Postgres cannot drop an enum value, so recreate "turn_status" without 'cancelled'
UPDATE "turn" SET "status" = 'failed' WHERE "status" = 'cancelled';
ALTER TYPE "turn_status" RENAME TO "turn_status_old";
CREATE TYPE "turn_status" AS ENUM ('in-progress', 'completed', 'failed');
ALTER TABLE "turn"
  ALTER COLUMN "status" DROP DEFAULT,
  ALTER COLUMN "status" TYPE "turn_status" USING "status"::text::"turn_status",
  ALTER COLUMN "status" SET DEFAULT 'in-progress';
DROP TYPE "turn_status_old";
