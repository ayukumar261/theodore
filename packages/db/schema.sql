-- Chat
CREATE TABLE chat (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  title text NOT NULL DEFAULT 'New conversation',
  description text NOT NULL DEFAULT '',
  inactive_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE turn_status AS ENUM ('in-progress', 'completed', 'failed');

-- Turn
CREATE TABLE turn (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  chat_id uuid NOT NULL REFERENCES chat (id) ON DELETE CASCADE,
  position integer NOT NULL,
  status turn_status NOT NULL DEFAULT 'in-progress',
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (chat_id, position)
);

CREATE TYPE message_role AS ENUM ('system', 'user', 'assistant');

-- Message
CREATE TABLE message (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  turn_id uuid NOT NULL REFERENCES turn (id) ON DELETE CASCADE,
  position integer NOT NULL,
  role message_role NOT NULL,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (turn_id, position)
);

CREATE TYPE part_type AS ENUM ('text', 'file', 'tool');

-- Part
CREATE TABLE part (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id uuid NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  position integer NOT NULL,
  type part_type NOT NULL,

  text text,

  media_type text,
  filename text,
  url text,

  tool_name text,
  tool_call_id text,
  input jsonb,
  output jsonb,
  error_text text,

  created_at timestamptz NOT NULL DEFAULT now(),

  UNIQUE (message_id, position),

  CONSTRAINT part_text_check CHECK (
    (type = 'text') = (text IS NOT NULL)
  ),
  CONSTRAINT part_file_check CHECK (
    CASE
      WHEN type = 'file' THEN media_type IS NOT NULL AND url IS NOT NULL
      ELSE media_type IS NULL AND filename IS NULL AND url IS NULL
    END
  ),
  CONSTRAINT part_tool_check CHECK (
    CASE
      -- A tool part holds its call and exactly one of a result or an error
      WHEN type = 'tool' THEN
        tool_name IS NOT NULL AND tool_call_id IS NOT NULL
        AND (output IS NULL) <> (error_text IS NULL)
      ELSE
        tool_name IS NULL AND tool_call_id IS NULL
        AND input IS NULL AND output IS NULL AND error_text IS NULL
    END
  )
);
