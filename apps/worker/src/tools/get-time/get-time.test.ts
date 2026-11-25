// Node
import assert from "node:assert/strict";
import { test } from "node:test";

// Tools
import { getTime } from "./get-time";

test("get_time returns a matching UTC instant and local time", async () => {
  // Read the clock in Tokyo
  const before = Date.now();
  const result = await getTime({
    id: "call-1",
    type: "function",
    function: { name: "get_time", arguments: '{"timezone":"Asia/Tokyo"}' },
  });

  // The UTC time is now, and the local time is the same instant in Tokyo
  assert.equal(result.isError, false);
  const value = JSON.parse(result.content);
  assert.equal(value.timezone, "Asia/Tokyo");
  assert.ok(
    Date.parse(value.utc) >= before && Date.parse(value.utc) <= Date.now(),
  );
  assert.equal(
    value.local,
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tokyo",
      dateStyle: "full",
      timeStyle: "long",
    }).format(new Date(value.utc)),
  );
});

test("bad tool arguments become model-readable errors", async () => {
  // Every malformed argument is an error the model can read
  for (const args of [
    "{",
    "null",
    "{}",
    '{"timezone":123}',
    '{"timezone":"Mars/Olympus"}',
  ]) {
    const result = await getTime({
      id: "call-1",
      type: "function",
      function: { name: "get_time", arguments: args },
    });
    assert.equal(result.isError, true);
    assert.match(result.content, /get_time failed/);
  }

  // A call meant for another tool is refused
  assert.equal(
    (
      await getTime({
        id: "call-1",
        type: "function",
        function: { name: "unknown", arguments: "{}" },
      })
    ).isError,
    true,
  );
});
