// Constants
export const TASK_QUEUE = "theodore";
export const SUBMIT_TURN = "submitTurn";
export const MANAGE_WAKE_UP = "manageWakeUp";
export const CONVERSATION_QUERY = "conversationState";
export const INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_TOOL_CALLS = 50;

export interface IncomingMessage {
  id: string;
  text: string;
  linqChatId?: string;
}

export interface WakeUp {
  id: string;
  instruction: string;
}

export type TurnInput = IncomingMessage | WakeUp;

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AssistantMessage {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
}

export type Message =
  | { role: "system" | "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolResult {
  content: string;
  isError: boolean;
}

export interface ScheduledWakeUp {
  id: string;
  instruction: string;
  nextRunAt: number;
  cron?: string;
  timezone: string;
  paused: boolean;
}

export type WakeUpCommand =
  | {
      action: "create";
      id?: string;
      instruction: string;
      at?: string;
      cron?: string;
      timezone?: string;
    }
  | { action: "delete" | "pause" | "resume" | "trigger"; id: string }
  | { action: "list" };

export type PlannedWakeUp =
  | { action: "create"; schedule: ScheduledWakeUp }
  | Exclude<WakeUpCommand, { action: "create" }>;

export interface ConversationState {
  pending: TurnInput[];
  wakeUps: ScheduledWakeUp[];
  lastActivityAt: number;
  linqChatId?: string;
}
