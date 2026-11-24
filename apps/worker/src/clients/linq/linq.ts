// Linq
import Linq from "@linqapp/sdk";

/**
 * createLinqClient prepares the Linq SDK for sending texts and verifying webhooks.
 *
 * SDK retries are off because Temporal retries the sendText activity, and
 * each text carries an idempotency key.
 *
 * @param env - Variables to read; defaults to the current process.
 * @returns A client that has not contacted Linq yet.
 * @throws Error when LINQ_API_KEY is missing.
 */
export function createLinqClient(env: NodeJS.ProcessEnv = process.env) {
  // Require the API key before building the client
  if (!env.LINQ_API_KEY?.trim()) throw new Error("LINQ_API_KEY is not set");
  return new Linq({
    apiKey: env.LINQ_API_KEY,
    webhookSecret: env.LINQ_WEBHOOK_SECRET,
    timeout: 15_000,
    maxRetries: 0,
  });
}
