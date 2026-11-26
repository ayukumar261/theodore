// Node
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";

// Linq
import { createLinqClient } from "../../clients/linq/linq";
import { createLinqServer } from "./linq";

// Agent
import type { IncomingMessage } from "../../agent/types";

// Constants
const PERSONAL_PHONE = "+15550000002";
const ENV = {
  LINQ_API_KEY: "test-key",
  LINQ_WEBHOOK_SECRET: `whsec_${Buffer.from("test-signing-secret-only").toString("base64")}`,
  LINQ_PHONE_NUMBER: "+15550000001",
  LINQ_ALLOWED_PHONE_NUMBERS: `${PERSONAL_PHONE}, +1 (555) 000-0005`,
};

/**
 * event builds a Linq message.received event from an allowed phone.
 *
 * @param messageId - Linq's message ID.
 * @param text - The text of the message's only part.
 * @returns The event, which tests may change before sending.
 */
function event(messageId = "message-1", text = "Hello") {
  return {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: "message.received",
    event_id: `event-${messageId}`,
    data: {
      id: messageId,
      direction: "inbound",
      chat: {
        id: "chat-1",
        is_group: false,
        owner_handle: { handle: ENV.LINQ_PHONE_NUMBER, is_me: true },
        health_status: { status: "HEALTHY" },
      },
      sender_handle: { handle: PERSONAL_PHONE, is_me: false },
      parts: [{ type: "text", value: text }],
    },
  };
}

/**
 * signedHeaders signs a body the way Linq does.
 *
 * @param body - The exact request body.
 * @param seconds - The signing time in Unix seconds; defaults to now.
 * @returns The content type and webhook signature headers.
 */
function signedHeaders(body: string, seconds = Math.floor(Date.now() / 1000)) {
  const signature = createHmac(
    "sha256",
    Buffer.from(ENV.LINQ_WEBHOOK_SECRET.slice(6), "base64"),
  )
    .update(`delivery-1.${seconds}.${body}`)
    .digest("base64");
  return {
    "Content-Type": "application/json",
    "webhook-id": "delivery-1",
    "webhook-timestamp": String(seconds),
    "webhook-signature": `v1,${signature}`,
  };
}

/**
 * setup starts a webhook server on an unused local port.
 *
 * @param t - The test that closes the server when it ends.
 * @param enqueue - Receives each accepted text.
 * @returns The server's base URL, and post, which sends an event to the
 *   webhook and resolves to the response status.
 */
async function setup(
  t: TestContext,
  enqueue: (message: IncomingMessage) => Promise<void>,
) {
  const server = createLinqServer(createLinqClient(ENV), enqueue, ENV);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /**
   * post sends an event to the webhook, signed unless headers are given.
   *
   * @param value - The event to send as JSON.
   * @param headers - Headers to send instead of a valid signature.
   * @returns The response status.
   */
  async function post(value: unknown, headers?: Record<string, string>) {
    const body = JSON.stringify(value);
    const response = await fetch(`${base}/webhooks/linq?version=2026-02-03`, {
      method: "POST",
      body,
      headers: headers ?? signedHeaders(body),
    });
    await response.text();
    return response.status;
  }
  return { base, post };
}

test("signed texts and links have stable message IDs independent of webhook deliveries", async (t) => {
  const received: IncomingMessage[] = [];
  const { post } = await setup(t, async (message) => {
    received.push(message);
  });

  // Deliver the same message twice under different event IDs
  const original = event();
  original.data.parts.push({ type: "link", value: "https://example.com" });
  assert.equal(await post(original), 200);
  assert.equal(
    await post({ ...original, event_id: "different-delivery" }),
    200,
  );

  // Both deliveries become the same input, with a UUIDv8 ID
  assert.deepEqual(received[0], received[1]);
  assert.match(
    received[0]!.id,
    /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  assert.equal(received[0]!.text, "Hello\nhttps://example.com");
  assert.equal(received[0]!.linqChatId, "chat-1");

  // Another message gets another ID
  assert.equal(await post(event("message-2")), 200);
  assert.notEqual(received[0]!.id, received[2]!.id);
});

test("accepts texts from each allowed phone, however it is written", async (t) => {
  const received: IncomingMessage[] = [];
  const { post } = await setup(t, async (message) => {
    received.push(message);
  });

  // The second allowed phone is written with spaces, parentheses, and a dash
  const second = event("message-2");
  second.data.sender_handle.handle = "+15550000005";
  assert.equal(await post(event()), 200);
  assert.equal(await post(second), 200);
  assert.equal(received.length, 2);
});

test("rejects unsigned, stale, future-dated, and tampered requests", async (t) => {
  const enqueue = t.mock.fn(async () => {});
  const { post } = await setup(t, enqueue);
  const body = JSON.stringify(event());

  // Send without a signature, outside the time window, and with another body
  assert.equal(await post(event(), {}), 401);
  for (const offset of [-600, 600])
    assert.equal(
      await post(
        event(),
        signedHeaders(body, Math.floor(Date.now() / 1000) + offset),
      ),
      401,
    );
  assert.equal(await post(event("tampered"), signedHeaders(body)), 401);

  // Nothing reaches the queue
  assert.equal(enqueue.mock.callCount(), 0);
});

test("ignores other senders, other lines, groups, outgoing events, opt-outs, and history", async (t) => {
  const enqueue = t.mock.fn(async () => {});
  const { post } = await setup(t, enqueue);

  // Build one event for each kind of message to ignore
  const stranger = event();
  stranger.data.sender_handle.handle = "+15550000003";
  const otherLine = event();
  otherLine.data.chat.owner_handle.handle = "+15550000004";
  const group = event();
  group.data.chat.is_group = true;
  const outbound = event();
  outbound.data.direction = "outbound";
  const self = event();
  self.data.sender_handle.is_me = true;
  const optedOut = event();
  optedOut.data.chat.health_status.status = "OPTED_OUT";
  const recovered = {
    ...event(),
    data: { ...event().data, reconciled_at: new Date().toISOString() },
  };

  // Each is acknowledged so Linq stops retrying, but none is queued
  for (const ignored of [
    stranger,
    otherLine,
    group,
    outbound,
    self,
    optedOut,
    recovered,
    { ...event(), event_type: "message.sent" },
    event("empty", "  "),
  ])
    assert.equal(await post(ignored), 200);
  assert.equal(enqueue.mock.callCount(), 0);
});

test("handles malformed payloads, body limits, health checks, and unsupported attachments", async (t) => {
  const received: IncomingMessage[] = [];
  const { base, post } = await setup(t, async (message) => {
    received.push(message);
  });

  // Malformed and oversized bodies are rejected
  assert.equal(await post({ ...event(), data: {} }), 400);
  assert.equal(await post({ ...event(), webhook_version: "2025-01-01" }), 400);
  assert.equal(await post(event("huge", "x".repeat(270_000))), 413);

  // An attachment is replaced by a note the model can read
  const media = {
    ...event(),
    data: { ...event().data, parts: [{ type: "media" }] },
  };
  assert.equal(await post(media), 200);
  assert.equal(
    received[0]!.text,
    "[Attachment omitted: only text messages are supported.]",
  );

  // The health check answers, and other paths are not found
  assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), {
    ok: true,
    agent: "theodore",
  });
  assert.equal((await fetch(`${base}/unknown`)).status, 404);
});

test("acknowledges only after enqueue completes and returns 503 on failure", async (t) => {
  // Hold each text in the queue until the test accepts it
  let accept!: () => void;
  let start!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let fail = false;
  const { post } = await setup(t, async () => {
    if (fail) throw new Error("Temporal unavailable");
    start();
    await accepted;
  });
  t.after(() => accept());

  // The webhook waits for the queue before answering
  let acknowledged = false;
  const response = post(event()).then((status) => {
    acknowledged = true;
    return status;
  });
  await started;
  assert.equal(acknowledged, false);
  accept();
  assert.equal(await response, 200);

  // A queue failure asks Linq to deliver again
  fail = true;
  assert.equal(await post(event("retry")), 503);
});

test("requires a signing secret, allowed phones, and a separate assistant phone number", () => {
  const client = createLinqClient(ENV);
  const enqueue = async () => {};

  // Each missing or invalid setting names itself
  assert.throws(() => createLinqClient({}), /LINQ_API_KEY/);
  assert.throws(
    () =>
      createLinqServer(client, enqueue, { ...ENV, LINQ_WEBHOOK_SECRET: "" }),
    /LINQ_WEBHOOK_SECRET/,
  );
  assert.throws(
    () =>
      createLinqServer(client, enqueue, {
        ...ENV,
        LINQ_PHONE_NUMBER: "invalid",
      }),
    /country code/,
  );
  for (const allowed of ["", "+15550000002,5550000005"])
    assert.throws(
      () =>
        createLinqServer(client, enqueue, {
          ...ENV,
          LINQ_ALLOWED_PHONE_NUMBERS: allowed,
        }),
      /LINQ_ALLOWED_PHONE_NUMBERS/,
    );
  assert.throws(
    () =>
      createLinqServer(client, enqueue, {
        ...ENV,
        LINQ_PHONE_NUMBER: PERSONAL_PHONE,
      }),
    /different numbers/,
  );
});
