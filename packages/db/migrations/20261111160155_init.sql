-- Create enum type "turn_status"
CREATE TYPE "turn_status" AS ENUM ('in-progress', 'completed', 'failed', 'cancelled');
-- Create enum type "message_role"
CREATE TYPE "message_role" AS ENUM ('system', 'user', 'assistant');
-- Create enum type "part_type"
CREATE TYPE "part_type" AS ENUM ('text', 'file', 'tool');
-- Create enum type "tool_state"
CREATE TYPE "tool_state" AS ENUM ('input-streaming', 'input-available', 'output-available', 'output-error');
-- Create "chat" table
CREATE TABLE "chat" (
  "id" uuid NOT NULL DEFAULT uuidv7(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("id")
);
-- Create "turn" table
CREATE TABLE "turn" (
  "id" uuid NOT NULL DEFAULT uuidv7(),
  "chat_id" uuid NOT NULL,
  "position" integer NOT NULL,
  "status" "turn_status" NOT NULL DEFAULT 'in-progress',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "turn_chat_id_position_key" UNIQUE ("chat_id", "position"),
  CONSTRAINT "turn_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chat" ("id") ON UPDATE NO ACTION ON DELETE CASCADE
);
-- Create "message" table
CREATE TABLE "message" (
  "id" uuid NOT NULL DEFAULT uuidv7(),
  "turn_id" uuid NOT NULL,
  "position" integer NOT NULL,
  "role" "message_role" NOT NULL,
  "metadata" jsonb NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("id"),
  CONSTRAINT "message_turn_id_position_key" UNIQUE ("turn_id", "position"),
  CONSTRAINT "message_turn_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "turn" ("id") ON UPDATE NO ACTION ON DELETE CASCADE
);
-- Create "part" table
CREATE TABLE "part" (
  "id" uuid NOT NULL DEFAULT uuidv7(),
  "message_id" uuid NOT NULL,
  "position" integer NOT NULL,
  "type" "part_type" NOT NULL,
  "text" text NULL,
  "media_type" text NULL,
  "filename" text NULL,
  "url" text NULL,
  "tool_name" text NULL,
  "tool_call_id" text NULL,
  "state" "tool_state" NULL,
  "input" jsonb NULL,
  "output" jsonb NULL,
  "error_text" text NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("id"),
  CONSTRAINT "part_message_id_position_key" UNIQUE ("message_id", "position"),
  CONSTRAINT "part_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "part_file_check" CHECK (
CASE
    WHEN (type = 'file'::part_type) THEN ((media_type IS NOT NULL) AND (url IS NOT NULL))
    ELSE ((media_type IS NULL) AND (filename IS NULL) AND (url IS NULL))
END),
  CONSTRAINT "part_text_check" CHECK ((type = 'text'::part_type) = (text IS NOT NULL)),
  CONSTRAINT "part_tool_check" CHECK (
CASE
    WHEN (type = 'tool'::part_type) THEN ((tool_name IS NOT NULL) AND (tool_call_id IS NOT NULL) AND (state IS NOT NULL))
    ELSE ((tool_name IS NULL) AND (tool_call_id IS NULL) AND (state IS NULL) AND (input IS NULL) AND (output IS NULL) AND (error_text IS NULL))
END)
);
