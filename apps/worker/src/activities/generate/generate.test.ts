// Node
import assert from "node:assert/strict";
import { test } from "node:test";

// Temporal
import { ApplicationFailure } from "@temporalio/common";

// OpenRouter
import OpenAI from "openai";

// Activities
import { createGenerate } from "./generate";

// Constants
const CALL = {
  id: "time-1",
  type: "function",
  function: { name: "get_time", arguments: '{"timezone":"UTC"}' },
};

test("OpenRouter receives the model, history, tools, and web search", async () => {
  // Check the request, then answer with a tool call
  const client = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://openrouter.ai/api/v1",
    maxRetries: 0,
    fetch: async (url, init) => {
      assert.equal(
        String(url),
        "https://openrouter.ai/api/v1/chat/completions",
      );
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "test-model");
      assert.deepEqual(body.messages, [{ role: "user", content: "Time?" }]);
      assert.deepEqual(
        body.tools.map(
          (tool: { type: string; function?: { name: string } }) =>
            tool.function?.name ?? tool.type,
        ),
        [
          "get_time",
          "schedule_wake_up",
          "update_chat",
          "openrouter:web_search",
        ],
      );
      assert.deepEqual(body.tools[3].parameters, {
        engine: "parallel",
        mode: "fast",
      });
      return Response.json({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "Let me check the time.",
              tool_calls: [CALL],
            },
          },
        ],
      });
    },
  });

  // The reply keeps its text and tool call
  const response = await createGenerate(
    client,
    "test-model",
  )([{ role: "user", content: "Time?" }]);
  assert.deepEqual(response.tool_calls, [CALL]);
  assert.equal(response.content, "Let me check the time.");
});

test("permanent API errors fail immediately; transient errors can retry", async () => {
  for (const status of [401, 429, 503]) {
    // Answer every request with this status
    const client = new OpenAI({
      apiKey: "test",
      maxRetries: 0,
      fetch: async () =>
        Response.json({ error: { message: "failure" } }, { status }),
    });

    // Only the authentication error stops retries
    await assert.rejects(
      createGenerate(client, "test")([]),
      (error: unknown) => {
        assert.ok(error instanceof ApplicationFailure);
        assert.equal(error.nonRetryable, status === 401);
        return true;
      },
    );
  }
});

test("empty and truncated model replies cannot complete a turn", async () => {
  for (const choice of [
    { finish_reason: "stop", message: { role: "assistant", content: "" } },
    {
      finish_reason: "length",
      message: { role: "assistant", content: "Partial" },
    },
  ]) {
    // Answer with an unusable reply
    const client = new OpenAI({
      apiKey: "test",
      fetch: async () => Response.json({ choices: [choice] }),
    });

    // The reply fails without retries
    await assert.rejects(
      createGenerate(client, "test")([]),
      (error: unknown) => {
        assert.ok(error instanceof ApplicationFailure && error.nonRetryable);
        return true;
      },
    );
  }
});
