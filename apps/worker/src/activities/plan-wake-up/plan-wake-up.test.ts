// Node
import assert from "node:assert/strict";
import { test } from "node:test";

// Activities
import { planWakeUp } from "./plan-wake-up";

// Constants
const NOW = Date.parse("2026-11-19T12:00:00Z");

test("one-time wake-ups require a future timestamp with an offset", async () => {
  // A future time with an offset becomes the next run time
  const result = await planWakeUp(
    {
      action: "create",
      id: "stable-id",
      instruction: "Check in",
      at: "2027-01-01T09:00:00-08:00",
    },
    NOW,
  );
  assert.equal(result.action, "create");
  if (result.action !== "create") return;
  assert.equal(result.schedule.id, "stable-id");
  assert.equal(result.schedule.nextRunAt, Date.parse("2027-01-01T17:00:00Z"));

  // Past times, times without an offset, and words are rejected
  for (const at of [
    "2026-01-01T00:00:00Z",
    "2027-01-01T09:00:00",
    "tomorrow",
  ]) {
    await assert.rejects(
      planWakeUp(
        { action: "create", id: "later", instruction: "Check in", at },
        NOW,
      ),
    );
  }
});

test("recurring wake-ups respect calendar timezones across daylight saving changes", async () => {
  // 9 AM in Los Angeles stays 9 AM on both sides of the change
  for (const [after, expected] of [
    ["2026-10-31T17:00:00Z", "2026-11-01T17:00:00Z"],
    ["2026-11-01T17:00:00Z", "2026-11-02T17:00:00Z"],
  ]) {
    const result = await planWakeUp(
      {
        action: "create",
        id: "daily",
        instruction: "Check in",
        cron: "0 9 * * *",
        timezone: "America/Los_Angeles",
      },
      Date.parse(after!),
    );
    assert.equal(result.action, "create");
    if (result.action === "create")
      assert.equal(
        new Date(result.schedule.nextRunAt).toISOString(),
        new Date(expected!).toISOString(),
      );
  }

  // A bad cron, both at and cron, neither, or a missing ID is rejected
  await assert.rejects(
    planWakeUp(
      {
        action: "create",
        id: "bad",
        instruction: "Check in",
        cron: "bad cron",
      },
      NOW,
    ),
  );
  await assert.rejects(
    planWakeUp(
      {
        action: "create",
        id: "bad",
        instruction: "Check in",
        cron: "0 9 * * *",
        at: "2027-01-01T00:00:00Z",
      },
      NOW,
    ),
    /not both. To repeat for a limited time, create one wake-up per date/,
  );
  await assert.rejects(
    planWakeUp({ action: "create", id: "bad", instruction: "Check in" }, NOW),
    /Provide at for a one-time wake-up or cron for a recurring one/,
  );
  await assert.rejects(planWakeUp({ action: "delete" }, NOW));
  await assert.rejects(
    planWakeUp(
      { action: "create", instruction: "Check in", cron: "0 9 * * *" },
      NOW,
    ),
  );
});
