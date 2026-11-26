// Node
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage as Request,
  type ServerResponse,
} from "node:http";

// Linq
import type Linq from "@linqapp/sdk";

// Zod
import { z } from "zod";

// Agent
import type { IncomingMessage } from "../../agent/types";

// Constants
const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const envelopeSchema = z.object({
  webhook_version: z.literal("2026-02-03"),
  event_type: z.string(),
  data: z.unknown(),
});
const messageSchema = z.object({
  id: identifier,
  direction: z.string(),
  reconciled_at: z.string().nullable().optional(),
  sender_handle: z.object({ handle: z.string(), is_me: z.boolean() }),
  chat: z.object({
    id: identifier,
    is_group: z.boolean(),
    owner_handle: z.object({ handle: z.string() }),
    health_status: z.object({ status: z.string() }),
  }),
  parts: z.array(z.object({ type: z.string(), value: z.string().optional() })),
});

/**
 * parseMessage turns a verified Linq event into an input for Theodore.
 *
 * Only direct, inbound texts from an allowed phone to the assistant's line
 * are accepted. All topics share one SMS thread, so Jev still routes each
 * text to its own conversation.
 *
 * @param event - The verified webhook body.
 * @param phoneNumber - The assistant's line.
 * @param allowedPhoneNumbers - The personal phones that may text it.
 * @returns The input to route, or null for an event to ignore, such as an
 *   outbound message, a group chat, an opt-out, or reconciled history.
 * @throws Error when the event does not match Linq's format.
 */
function parseMessage(
  event: unknown,
  phoneNumber: string,
  allowedPhoneNumbers: string[],
): IncomingMessage | null {
  // Ignore everything except direct texts from an allowed phone
  const envelope = envelopeSchema.parse(event);
  if (envelope.event_type !== "message.received") return null;
  const data = messageSchema.parse(envelope.data);
  if (
    data.direction !== "inbound" ||
    data.sender_handle.is_me ||
    data.chat.is_group ||
    data.reconciled_at ||
    data.chat.owner_handle.handle !== phoneNumber ||
    !allowedPhoneNumbers.includes(data.sender_handle.handle) ||
    data.chat.health_status.status === "OPTED_OUT"
  )
    return null;

  // Keep text and links; mark attachments so the agent can ask for text
  const parts = data.parts.filter(
    (part) => part.type === "text" || part.type === "link",
  );
  if (parts.some((part) => part.value === undefined))
    throw new Error("Missing text");
  let text = parts
    .map((part) => part.value)
    .join("\n")
    .trim();
  if (parts.length !== data.parts.length)
    text += "\n[Attachment omitted: only text messages are supported.]";
  if (!text.trim()) return null;

  // Derive the input ID from the Linq message as a UUIDv8, which fits Postgres.
  // Repeated deliveries get the same ID, even with new webhook event IDs or
  // after Temporal's retention period
  const bytes = createHash("sha256")
    .update(`theodore:linq:${data.chat.id}:${data.id}`)
    .digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { id, text: text.trim(), linqChatId: data.chat.id };
}

/**
 * toPhoneNumber removes spaces, parentheses, dots, and dashes from a phone
 * number.
 *
 * @param value - A phone number as written, such as "+1 (555) 000-0001".
 * @returns The number, such as "+15550000001", or an empty string when it is
 *   missing or has no country code.
 */
function toPhoneNumber(value: string | undefined): string {
  const phoneNumber = value?.replace(/[\s().-]/g, "") ?? "";
  return /^\+[1-9]\d{7,14}$/.test(phoneNumber) ? phoneNumber : "";
}

/**
 * createLinqServer builds the HTTP server for Linq webhooks and health checks.
 *
 * It serves POST /webhooks/linq and GET /healthz. A text is acknowledged only
 * after enqueue durably stores it; otherwise the server returns HTTP 503 and
 * Linq delivers it again.
 *
 * @param client - The Linq client, which verifies webhook signatures.
 * @param enqueue - Starts the receive workflow for an accepted text.
 * @param env - Variables to read; defaults to the current process.
 * @returns A server that is not listening yet.
 * @throws Error when the webhook secret, the assistant's line, or the allowed
 *   phones are missing or invalid.
 */
export function createLinqServer(
  client: Linq,
  enqueue: (message: IncomingMessage) => Promise<void>,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (!env.LINQ_WEBHOOK_SECRET?.trim())
    throw new Error("LINQ_WEBHOOK_SECRET is not set");

  // Read the assistant's line and the allowed phones, which need country codes
  const phoneNumber = toPhoneNumber(env.LINQ_PHONE_NUMBER);
  if (!phoneNumber)
    throw new Error(
      "Set LINQ_PHONE_NUMBER to a phone number with a country code",
    );
  const allowedPhoneNumbers = (env.LINQ_ALLOWED_PHONE_NUMBERS ?? "")
    .split(",")
    .map(toPhoneNumber);
  if (allowedPhoneNumbers.includes(""))
    throw new Error(
      "Set LINQ_ALLOWED_PHONE_NUMBERS to comma-separated phone numbers with country codes",
    );
  if (allowedPhoneNumbers.includes(phoneNumber))
    throw new Error(
      "The assistant line and your personal phone must be different numbers",
    );

  // Return 503 when a text could not be queued, so Linq delivers it again
  return createServer(
    { requestTimeout: 10_000, headersTimeout: 10_000 },
    (req, res) => {
      void handle(req, res).catch(() => {
        console.error(
          "Linq webhook could not be queued; returning 503 for retry",
        );
        if (!res.headersSent) res.writeHead(503);
        res.end();
      });
    },
  );

  /**
   * handle answers one HTTP request: a health check or a Linq webhook.
   *
   * @param req - The incoming request, read at most once.
   * @param res - Receives the status code, and a body for health checks.
   */
  async function handle(req: Request, res: ServerResponse): Promise<void> {
    // Answer health checks
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "GET" && path === "/healthz") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"ok":true,"agent":"theodore"}');
      return;
    }
    if (req.method !== "POST" || path !== "/webhooks/linq") {
      res.writeHead(404).end();
      return;
    }

    // Read the body, up to 256 KB
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 256 * 1024) {
        res.writeHead(413, { Connection: "close" }).end();
        return;
      }
      chunks.push(bytes);
    }

    // Verify the signature against the raw body
    const headers: Record<string, string> = {};
    for (const name of [
      "webhook-id",
      "webhook-timestamp",
      "webhook-signature",
    ]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    let event: unknown;
    try {
      event = client.webhooks.unwrap(Buffer.concat(chunks).toString("utf8"), {
        headers,
      });
    } catch {
      res.writeHead(401).end();
      return;
    }

    // Reject a signed event in an unexpected format
    let message: IncomingMessage | null;
    try {
      message = parseMessage(event, phoneNumber, allowedPhoneNumbers);
    } catch {
      res.writeHead(400).end();
      return;
    }

    // Acknowledge only after Temporal durably stores the receive workflow
    if (message) await enqueue(message);
    res.writeHead(200).end();
  }
}
