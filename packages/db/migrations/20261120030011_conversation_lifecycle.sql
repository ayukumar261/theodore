-- Modify "chat" table
ALTER TABLE "chat" ADD COLUMN "title" text NOT NULL DEFAULT 'New conversation', ADD COLUMN "summary" text NOT NULL DEFAULT '', ADD COLUMN "inactive_at" timestamptz NULL;
