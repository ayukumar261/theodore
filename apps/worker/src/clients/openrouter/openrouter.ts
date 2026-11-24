// OpenRouter
import OpenAI from "openai";

/**
 * createOpenRouterClient prepares an OpenAI SDK client that talks to OpenRouter.
 *
 * The same client writes replies (generate) and asks Jev for routing
 * decisions (routeMessage). SDK retries are off because Temporal retries the
 * activities that use it.
 *
 * @returns A client that has not contacted OpenRouter yet.
 * @throws Error when OPENROUTER_API_KEY is missing.
 */
export function createOpenRouterClient() {
  // Require the API key before building the client
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY in .env");
  return new OpenAI({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
    timeout: 90_000,
    maxRetries: 0,
  });
}
