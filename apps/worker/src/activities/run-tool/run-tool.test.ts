// Node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

// Database
import { createDatabaseClient } from "../../clients/database/database";

// Activities
import { createRunTool } from "./run-tool";

test("runs the tool named in the call", async (t) => {
  const db = createDatabaseClient();
  t.after(() => db.destroy());

  // Call get_time through runTool
  const result = await createRunTool(db)(
    {
      id: "time-1",
      type: "function",
      function: { name: "get_time", arguments: '{"timezone":"Asia/Tokyo"}' },
    },
    randomUUID(),
  );

  // The result comes from get_time
  assert.equal(result.isError, false);
  assert.equal(JSON.parse(result.content).timezone, "Asia/Tokyo");
});

test("an unknown tool returns an error result instead of throwing", async (t) => {
  const db = createDatabaseClient();
  t.after(() => db.destroy());

  // The model reads the error and the turn continues
  assert.deepEqual(
    await createRunTool(db)(
      {
        id: "email-1",
        type: "function",
        function: { name: "send_email", arguments: "{}" },
      },
      randomUUID(),
    ),
    { content: "Unknown tool: send_email", isError: true },
  );
});
