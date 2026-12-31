#!/usr/bin/env node
/**
 * Playwright regression suite for Coach tab switching, cold load, streaming
 * persistence, scroll/draft restoration, thread switching, and workout sync.
 *
 * Usage:
 *   APP_URL=http://127.0.0.1:8081 NODE_PATH=/path/to/node_modules node scripts/test_coach_regressions.mjs
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwrightModule = process.env.PLAYWRIGHT_MODULE || "playwright";
const { webkit } = require(playwrightModule);

const APP_URL = process.env.APP_URL || "http://127.0.0.1:8081";

const MOCK_DASHBOARD = {
  latest_health: {
    date: "2026-12-30",
    sleep_score: 84,
    sleep_seconds: 28200,
    hrv: 64,
    hrv_status: "BALANCED",
    body_battery: 88,
    readiness_score: 80,
    resting_hr: 48,
    steps: 8420,
  },
  health_trend: [],
  daily_volume: [],
  weekly_summary: { activity_count: 4, distance_m: 38000, duration_s: 11200 },
  activities: Array.from({ length: 12 }, (_, i) => ({
    activity_id: `act-${i + 1}`,
    date: `2026-12-${String(30 - i).padStart(2, "0")}T07:30:00`,
    name: `Morning Run #${i + 1}`,
    sport_type: "running",
    distance_m: 9500,
    duration_s: 2800,
    avg_hr: 146,
    max_hr: 168,
    calories: 640,
    elevation_m: 92,
  })),
  pending_workout_count: 1,
  last_sync: null,
  sync_running: false,
  has_garmin_tokens: true,
  has_anthropic_key: true,
  mcp_connected: true,
  mcp_tool_count: 12,
};

function makeMessages(sessionId, count, workoutIds = []) {
  const msgs = [];
  for (let i = 0; i < count; i++) {
    const role = i % 2 === 0 ? "user" : "assistant";
    msgs.push({
      id: 1000 + i,
      session_id: sessionId,
      role,
      content:
        role === "user"
          ? `User message ${i + 1} in ${sessionId}: how should I pace my workout today?`
          : `Assistant response ${i + 1} in ${sessionId}.\n\n` +
            "Your readiness and HRV look solid today. Keep the warmup relaxed and hit smooth threshold splits.\n\n" +
            "- Warmup: 15 min easy\n- Main set: 5 x 1km at threshold\n- Cooldown: 10 min easy\n\n" +
            "Let me know if you want to adjust recovery intervals or push this to your Garmin calendar.",
      model_used: role === "assistant" ? "claude-sonnet-4-5" : null,
      tool_calls: [],
      workout_ids: i === count - 1 ? workoutIds : [],
      cost_usd: role === "assistant" ? 0.012 : undefined,
      created_at: new Date(Date.now() - (count - i) * 60000).toISOString(),
    });
  }
  return msgs;
}

async function installRecorder(page) {
  await page.evaluate(() => {
    window.__transitions = [];
    window.__recording = false;
    window.__tClick = 0;

    function readState() {
      const pane = document.querySelector(".coach-tab-pane");
      const coachVisible = Boolean(pane && !pane.hidden);
      const headerTitle =
        document.querySelector(".thread-trigger-title")?.textContent?.trim() ?? null;
      const emptyVisible = Boolean(
        coachVisible && document.querySelector(".coach-empty")
      );
      const emptyTitle =
        document.querySelector(".coach-empty-title")?.textContent?.trim() ?? null;
      const msgCount = document.querySelectorAll(".chat-turn").length;
      const scrollY = Math.round(window.scrollY);
      return { coachVisible, headerTitle, emptyVisible, emptyTitle, msgCount, scrollY };
    }

    let lastKey = "";
    function record(source) {
      if (!window.__recording) return;
      const st = readState();
      const key = JSON.stringify(st);
      if (key !== lastKey) {
        lastKey = key;
        window.__transitions.push({
          t: Math.round((performance.now() - window.__tClick) * 10) / 10,
          source,
          ...st,
        });
      }
    }

    if (!window.__recorderInstalled) {
      window.__recorderInstalled = true;
      const mo = new MutationObserver(() => record("mutation"));
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["hidden", "class"],
      });
      function tick() {
        record("raf");
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    window.__startRecord = () => {
      window.__transitions = [];
      lastKey = "";
      window.__tClick = performance.now();
      window.__recording = true;
      record("start");
    };
    window.__stopRecord = () => {
      window.__recording = false;
      return window.__transitions;
    };
  });
}

async function runTest(name, fn) {
  process.stdout.write(`• ${name} ... `);
  try {
    await fn();
    console.log("PASS");
  } catch (err) {
    console.log("FAIL");
    throw err;
  }
}

async function createMobilePage(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  return { context, page };
}

async function main() {
  const browser = await webkit.launch({ headless: true });

  try {
    // -----------------------------------------------------------------------
    // 1. Cold load against REAL backend (with controlled latency) + parallel fetch
    // -----------------------------------------------------------------------
    await runTest("Cold load: parallel fetch, no empty flash, no scrollY=0 flash, no redundant calls", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await installRecorder(page);

        const netEvents = [];
        let threadsStartedAt = 0;
        let threadsResolvedAt = 0;
        let historyStartedAt = 0;
        let threadsCount = 0;
        let historyCount = 0;

        await page.route("**/api/chat/threads*", async (route) => {
          threadsCount++;
          if (!threadsStartedAt) threadsStartedAt = Date.now();
          netEvents.push({ type: "threads_req", t: Date.now() });
          await new Promise((r) => setTimeout(r, 140));
          await route.continue();
          if (!threadsResolvedAt) threadsResolvedAt = Date.now();
        });
        await page.route("**/api/chat/history*", async (route) => {
          historyCount++;
          if (!historyStartedAt) historyStartedAt = Date.now();
          netEvents.push({ type: "history_req", t: Date.now() });
          await new Promise((r) => setTimeout(r, 140));
          await route.continue();
        });

        await page.evaluate(() => window.__startRecord());
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-turn", { timeout: 5000 });
        await page.waitForTimeout(250);
        const transitions = await page.evaluate(() => window.__stopRecord());

        // Parallel fetch: history request started BEFORE threads resolved
        assert.ok(
          historyStartedAt > 0 && historyStartedAt < threadsResolvedAt,
          `Expected /history to start in parallel before /threads resolved (history=${historyStartedAt}, threadsResolved=${threadsResolvedAt})`
        );

        // Zero empty-state flash at any point during cold load
        const emptyFlashes = transitions.filter((t) => t.emptyVisible);
        assert.equal(
          emptyFlashes.length,
          0,
          `Unexpected .coach-empty flash on cold load: ${JSON.stringify(emptyFlashes)}`
        );

        // No painted rAF frame with messages at scrollY === 0
        const badRafFrames = transitions.filter(
          (t) => t.source === "raf" && t.msgCount > 0 && t.scrollY === 0
        );
        assert.equal(
          badRafFrames.length,
          0,
          `Messages painted at scrollY=0 before snapping to bottom: ${JSON.stringify(badRafFrames)}`
        );

        // No duplicate fetch immediately after initial mount settles
        assert.equal(threadsCount, 1, `Expected 1 /threads fetch on cold load, got ${threadsCount}`);
        assert.equal(historyCount, 1, `Expected 1 /history fetch on cold load, got ${historyCount}`);
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 2. Tab switch round-trip: zero flash, draft/scroll preserved, UI cleanly hidden
    // -----------------------------------------------------------------------
    await runTest("Tab switch round-trip: zero flash, draft & per-tab scroll preserved, overlays hidden", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await installRecorder(page);

        // Scroll Today down first to test Today scroll preservation too
        await page.evaluate(() => window.scrollTo(0, 260));
        await page.waitForTimeout(60);

        // Enter Coach
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-turn", { timeout: 5000 });
        await page.waitForTimeout(150);

        // Type a draft, open overflow menu, and scroll mid-thread
        await page.fill(".composer-input", "Keep this draft safe across tabs");
        await page.getByRole("button", { name: "Coach options" }).click();
        await page.waitForSelector(".coach-overflow-menu");
        await page.evaluate(() => window.scrollTo(0, 220));
        await page.waitForTimeout(100);

        // Switch to Today
        await page.getByRole("button", { name: "Today" }).click();
        await page.waitForTimeout(150);

        const whileOnToday = await page.evaluate(() => ({
          todayScrollY: Math.round(window.scrollY),
          composerVisible:
            getComputedStyle(document.querySelector(".chat-composer")).display !== "none" &&
            document.querySelector(".chat-composer").getBoundingClientRect().height > 0,
          overflowOpen: Boolean(document.querySelector(".coach-overflow-menu")),
          scrollBtnVisible: Boolean(document.querySelector(".scroll-bottom-btn")),
        }));
        assert.ok(
          Math.abs(whileOnToday.todayScrollY - 260) <= 5,
          `Expected Today scrollY~260, got ${whileOnToday.todayScrollY}`
        );
        assert.equal(whileOnToday.composerVisible, false, "Coach composer must be hidden on Today");
        assert.equal(whileOnToday.overflowOpen, false, "Coach overflow menu must close on tab leave");
        assert.equal(whileOnToday.scrollBtnVisible, false, "Coach scroll-to-bottom button must hide on Today");

        // Record switching back to Coach (even with delayed background revalidation)
        await page.route("**/api/chat/history*", async (route) => {
          await new Promise((r) => setTimeout(r, 150));
          await route.continue();
        });

        await page.evaluate(() => window.__startRecord());
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForTimeout(300);
        const transitions = await page.evaluate(() => window.__stopRecord());

        const emptyFlashes = transitions.filter((t) => t.emptyVisible);
        assert.equal(emptyFlashes.length, 0, `Empty state flashed on tab return: ${JSON.stringify(emptyFlashes)}`);

        const zeroMsgFrames = transitions.filter((t) => t.coachVisible && t.msgCount === 0);
        assert.equal(zeroMsgFrames.length, 0, `Messages disappeared on tab return: ${JSON.stringify(zeroMsgFrames)}`);

        const afterReturn = await page.evaluate(() => ({
          draft: document.querySelector(".composer-input")?.value,
          scrollY: Math.round(window.scrollY),
        }));
        assert.equal(afterReturn.draft, "Keep this draft safe across tabs");
        assert.ok(
          Math.abs(afterReturn.scrollY - 220) <= 5,
          `Expected Coach scrollY~220 restored, got ${afterReturn.scrollY}`
        );
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 3. Mid-stream tab switch: SSE keeps running & doesn't hijack Today scroll
    // -----------------------------------------------------------------------
    await runTest("Mid-stream tab switch: stream continues in background without scrolling Today", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        const baseMessages = makeMessages("default", 6);
        let streamAborted = false;
        let streamCompleted = false;

        await page.route("**/api/dashboard", (route) =>
          route.fulfill({ json: MOCK_DASHBOARD })
        );
        await page.route("**/api/chat/threads*", (route) =>
          route.fulfill({
            json: {
              threads: [
                {
                  id: "default",
                  title: "Daily Check-ins",
                  archived: false,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  message_count: baseMessages.length,
                  cost_usd: 0.05,
                  last_message_at: new Date().toISOString(),
                  last_message_preview: "Preview",
                },
              ],
            },
          })
        );
        await page.route("**/api/chat/history*", (route) =>
          route.fulfill({
            json: {
              session_id: "default",
              thread: { id: "default", title: "Daily Check-ins", archived: false },
              has_anthropic_key: true,
              session_cost_usd: 0.05,
              messages: baseMessages,
              workouts: {},
            },
          })
        );

        // Intercept window.fetch for /api/chat in-page so we can stream real incremental chunks
        await page.addInitScript(() => {
          const origFetch = window.fetch.bind(window);
          window.__streamMeta = { aborted: false, completed: false, chunksSent: 0 };
          window.fetch = async (input, init) => {
            const url = typeof input === "string" ? input : input.url;
            if (url === "/api/chat" && init?.method === "POST") {
              const signal = init.signal;
              if (signal) {
                signal.addEventListener("abort", () => {
                  window.__streamMeta.aborted = true;
                });
              }
              const encoder = new TextEncoder();
              const stream = new ReadableStream({
                async start(controller) {
                  const send = (obj) => {
                    if (signal?.aborted) return;
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)
                    );
                  };
                  send({
                    type: "meta",
                    model: "claude-sonnet-4-5",
                    tier: "coach",
                    mode: "auto",
                    reason: "test",
                  });
                  send({ type: "delta", text: "First half of streaming answer. " });
                  window.__streamMeta.chunksSent = 1;

                  await new Promise((r) => setTimeout(r, 300));
                  if (signal?.aborted) {
                    controller.close();
                    return;
                  }
                  send({ type: "delta", text: "Second half completed while on Today tab!" });
                  window.__streamMeta.chunksSent = 2;

                  await new Promise((r) => setTimeout(r, 100));
                  if (signal?.aborted) {
                    controller.close();
                    return;
                  }
                  send({
                    type: "done",
                    session_cost_usd: 0.07,
                    message: {
                      id: 9999,
                      session_id: "default",
                      role: "assistant",
                      content:
                        "First half of streaming answer. Second half completed while on Today tab!",
                      model_used: "claude-sonnet-4-5",
                      tool_calls: [],
                      workout_ids: [],
                      cost_usd: 0.02,
                      created_at: new Date().toISOString(),
                    },
                  });
                  window.__streamMeta.completed = true;
                  controller.close();
                },
              });
              return new Response(stream, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
              });
            }
            return origFetch(input, init);
          };
        });

        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-turn");

        // Send a prompt and wait for first streamed chunk
        await page.fill(".composer-input", "Give me a training update");
        await page.getByRole("button", { name: "Send message" }).click();
        await page.waitForFunction(() =>
          document.body.textContent?.includes("First half of streaming answer.")
        );

        // Immediately switch to Today mid-stream
        await page.getByRole("button", { name: "Today" }).click();
        await page.evaluate(() => window.scrollTo(0, 0));

        // Wait until stream finishes in the background
        await page.waitForFunction(() => window.__streamMeta.completed === true, null, {
          timeout: 4000,
        });

        const meta = await page.evaluate(() => ({
          ...window.__streamMeta,
          todayScrollY: Math.round(window.scrollY),
        }));
        streamAborted = meta.aborted;
        streamCompleted = meta.completed;

        assert.equal(streamAborted, false, "Switching tabs mid-stream must NOT abort the stream");
        assert.equal(streamCompleted, true, "Stream should finish in the background");
        assert.equal(meta.todayScrollY, 0, `Background stream hijacked Today scrollY (${meta.todayScrollY})`);

        // Return to Coach and verify completed message is there & scrolled to bottom
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForTimeout(100);
        const coachState = await page.evaluate(() => ({
          text: document.querySelector(".chat-scroll")?.textContent ?? "",
          emptyVisible: Boolean(document.querySelector(".coach-empty")),
          scrollY: Math.round(window.scrollY),
        }));
        assert.ok(
          coachState.text.includes("Second half completed while on Today tab!"),
          "Completed streamed reply missing after returning to Coach"
        );
        assert.equal(coachState.emptyVisible, false);
        assert.ok(coachState.scrollY > 0, "Expected Coach to snap to latest message at bottom");
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 4. Multi-thread switching + genuinely empty thread + cached header title
    // -----------------------------------------------------------------------
    await runTest("Thread switching: cached custom title, empty thread works, populated thread never flashes empty", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        const marathonMsgs = makeMessages("thread-marathon", 6);
        const threads = [
          {
            id: "default",
            title: "Daily Check-ins",
            archived: false,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            message_count: 0,
            cost_usd: 0,
            last_message_at: null,
            last_message_preview: null,
          },
          {
            id: "thread-marathon",
            title: "Marathon Block",
            archived: false,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            message_count: marathonMsgs.length,
            cost_usd: 0.08,
            last_message_at: new Date().toISOString(),
            last_message_preview: "Preview",
          },
        ];

        await page.route("**/api/dashboard", (route) =>
          route.fulfill({ json: MOCK_DASHBOARD })
        );
        await page.route("**/api/chat/threads*", async (route) => {
          await new Promise((r) => setTimeout(r, 120));
          await route.fulfill({ json: { threads } });
        });
        await page.route("**/api/chat/history*", async (route) => {
          const url = new URL(route.request().url());
          const sid = url.searchParams.get("session_id") || "default";
          await new Promise((r) => setTimeout(r, 120));
          if (sid === "thread-marathon") {
            await route.fulfill({
              json: {
                session_id: sid,
                thread: threads[1],
                has_anthropic_key: true,
                session_cost_usd: 0.08,
                messages: marathonMsgs,
                workouts: {},
              },
            });
          } else {
            await route.fulfill({
              json: {
                session_id: sid,
                thread: threads[0],
                has_anthropic_key: true,
                session_cost_usd: 0,
                messages: [],
                workouts: {},
              },
            });
          }
        });

        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await page.evaluate(() => {
          window.localStorage.setItem("garmindash.active_thread_id", "thread-marathon");
          window.localStorage.setItem("garmindash.active_thread_title", "Marathon Block");
        });
        await installRecorder(page);

        await page.evaluate(() => window.__startRecord());
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-turn");
        const coldCustomTransitions = await page.evaluate(() => window.__stopRecord());

        // Header should immediately show "Marathon Block", never "Daily Check-ins"
        const wrongHeaders = coldCustomTransitions.filter(
          (t) => t.coachVisible && t.headerTitle !== "Marathon Block"
        );
        assert.equal(wrongHeaders.length, 0, `Wrong header flash: ${JSON.stringify(wrongHeaders)}`);
        assert.equal(
          coldCustomTransitions.filter((t) => t.emptyVisible).length,
          0,
          "Empty state flashed on custom thread cold load"
        );

        // Switch to genuinely empty thread ("Daily Check-ins")
        await page.getByRole("button", { name: "Switch coach thread" }).click();
        await page.locator(".thread-select-btn", { hasText: "Daily Check-ins" }).click();
        await page.waitForSelector(".coach-empty", { timeout: 3000 });
        const emptyHeading = await page.locator(".coach-empty-title").textContent();
        assert.equal(emptyHeading?.trim(), "Daily Check-ins");

        // Switch back to "Marathon Block" — should restore from cache immediately with zero empty flash
        await page.getByRole("button", { name: "Switch coach thread" }).click();
        await page.evaluate(() => window.__startRecord());
        await page.locator(".thread-select-btn", { hasText: "Marathon Block" }).click();
        await page.waitForSelector(".chat-turn", { timeout: 3000 });
        await page.waitForTimeout(200);
        const switchBackTransitions = await page.evaluate(() => window.__stopRecord());

        const switchEmptyFlashes = switchBackTransitions.filter(
          (t) => t.headerTitle === "Marathon Block" && t.emptyVisible
        );
        assert.equal(
          switchEmptyFlashes.length,
          0,
          `Empty state flashed when switching to populated thread: ${JSON.stringify(switchEmptyFlashes)}`
        );
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 5. Deleted saved thread fallback never flashes empty before redirecting
    // -----------------------------------------------------------------------
    await runTest("Deleted saved thread: redirects cleanly to default without flashing empty", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        const defaultMsgs = makeMessages("default", 4);
        await page.route("**/api/dashboard", (route) =>
          route.fulfill({ json: MOCK_DASHBOARD })
        );
        await page.route("**/api/chat/threads*", async (route) => {
          await new Promise((r) => setTimeout(r, 150));
          await route.fulfill({
            json: {
              threads: [
                {
                  id: "default",
                  title: "Daily Check-ins",
                  archived: false,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  message_count: defaultMsgs.length,
                  cost_usd: 0.04,
                  last_message_at: new Date().toISOString(),
                  last_message_preview: "Preview",
                },
              ],
            },
          });
        });
        await page.route("**/api/chat/history*", async (route) => {
          const sid = new URL(route.request().url()).searchParams.get("session_id");
          if (sid === "deleted-thread-xyz") {
            // Responds FASTER than /threads with thread: null
            await route.fulfill({
              json: {
                session_id: sid,
                thread: null,
                has_anthropic_key: true,
                session_cost_usd: 0,
                messages: [],
                workouts: {},
              },
            });
          } else {
            await route.fulfill({
              json: {
                session_id: "default",
                thread: { id: "default", title: "Daily Check-ins", archived: false },
                has_anthropic_key: true,
                session_cost_usd: 0.04,
                messages: defaultMsgs,
                workouts: {},
              },
            });
          }
        });

        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await page.evaluate(() => {
          window.localStorage.setItem("garmindash.active_thread_id", "deleted-thread-xyz");
        });
        await installRecorder(page);

        await page.evaluate(() => window.__startRecord());
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-turn", { timeout: 5000 });
        const transitions = await page.evaluate(() => window.__stopRecord());

        const emptyFlashes = transitions.filter((t) => t.emptyVisible);
        assert.equal(
          emptyFlashes.length,
          0,
          `Deleted thread flashed empty state before redirect: ${JSON.stringify(emptyFlashes)}`
        );
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 6. Inline WorkoutCard revalidates cleanly after returning from Workouts tab
    // -----------------------------------------------------------------------
    await runTest("WorkoutCard sync: returning from Workouts updates inline status silently", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        let workoutStatus = "draft";
        const makeWorkout = () => ({
          id: "wk-1",
          name: "5x1km Threshold",
          description: "Threshold intervals",
          tool_name: "create_workout",
          payload: { sport: "running", steps: [] },
          status: workoutStatus,
          garmin_id: workoutStatus === "pushed" ? "garmin-999" : null,
          scheduled_date: "2026-12-31",
          error_message: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        const msgs = makeMessages("default", 2, ["wk-1"]);

        await page.route("**/api/dashboard", (route) =>
          route.fulfill({ json: MOCK_DASHBOARD })
        );
        await page.route("**/api/workouts", (route) =>
          route.fulfill({ json: { workouts: [makeWorkout()] } })
        );
        await page.route("**/api/chat/threads*", (route) =>
          route.fulfill({
            json: {
              threads: [
                {
                  id: "default",
                  title: "Daily Check-ins",
                  archived: false,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  message_count: msgs.length,
                  cost_usd: 0.02,
                  last_message_at: new Date().toISOString(),
                  last_message_preview: "Preview",
                },
              ],
            },
          })
        );
        await page.route("**/api/chat/history*", (route) =>
          route.fulfill({
            json: {
              session_id: "default",
              thread: { id: "default", title: "Daily Check-ins", archived: false },
              has_anthropic_key: true,
              session_cost_usd: 0.02,
              messages: msgs,
              workouts: { "wk-1": makeWorkout() },
            },
          })
        );

        await page.goto(APP_URL, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForSelector(".chat-workout-wrap");

        const beforeStatus = await page.locator(".chat-workout-wrap").textContent();
        assert.ok(
          beforeStatus?.includes("Needs approval"),
          `Expected "Needs approval" card, got: ${beforeStatus}`
        );

        // Hop to Workouts tab, simulate push/approval
        await page.getByRole("button", { name: /Workouts/ }).click();
        await page.waitForTimeout(100);
        workoutStatus = "pushed";

        // Return to Coach — inline WorkoutCard should silently update to "On Garmin Connect"
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForFunction(
          () =>
            document
              .querySelector(".chat-workout-wrap")
              ?.textContent?.includes("On Garmin Connect"),
          null,
          { timeout: 3000 }
        );
      } finally {
        await context.close();
      }
    });

    // -----------------------------------------------------------------------
    // 7. Workouts tab switching never flashes "Loading workouts"
    // -----------------------------------------------------------------------
    await runTest("Workouts tab: instant render from cache with zero 'Loading workouts' flash", async () => {
      const { context, page } = await createMobilePage(browser);
      try {
        await page.goto(APP_URL, { waitUntil: "networkidle" });

        // Slow down /api/workouts after initial prefetch to ensure repeat visits stay instant
        await page.route("**/api/workouts", async (route) => {
          await new Promise((r) => setTimeout(r, 180));
          await route.continue();
        });

        await page.evaluate(() => {
          window.__workoutTransitions = [];
          window.__workoutRecording = false;
          const record = (source) => {
            if (!window.__workoutRecording) return;
            const emptyHeading =
              document.querySelector(".empty-state h3")?.textContent?.trim() ?? null;
            const cardCount = document.querySelectorAll(".workout-card").length;
            window.__workoutTransitions.push({ source, emptyHeading, cardCount });
          };
          const mo = new MutationObserver(() => record("mutation"));
          mo.observe(document.body, { childList: true, subtree: true, characterData: true });
          const tick = () => {
            record("raf");
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          window.__startWorkoutRecord = () => {
            window.__workoutTransitions = [];
            window.__workoutRecording = true;
          };
          window.__stopWorkoutRecord = () => {
            window.__workoutRecording = false;
            return window.__workoutTransitions;
          };
        });

        // Switch Today -> Workouts
        await page.evaluate(() => window.__startWorkoutRecord());
        await page.getByRole("button", { name: /Workouts/ }).click();
        await page.waitForTimeout(300);
        const firstVisit = await page.evaluate(() => window.__stopWorkoutRecord());
        const loadingFlashes1 = firstVisit.filter((t) => t.emptyHeading === "Loading workouts");
        assert.equal(
          loadingFlashes1.length,
          0,
          `Flashed 'Loading workouts' on Today -> Workouts: ${JSON.stringify(loadingFlashes1)}`
        );

        // Switch Workouts -> Coach -> Workouts
        await page.getByRole("button", { name: "Coach" }).click();
        await page.waitForTimeout(120);
        await page.evaluate(() => window.__startWorkoutRecord());
        await page.getByRole("button", { name: /Workouts/ }).click();
        await page.waitForTimeout(300);
        const fromCoach = await page.evaluate(() => window.__stopWorkoutRecord());
        const loadingFlashes2 = fromCoach.filter((t) => t.emptyHeading === "Loading workouts");
        assert.equal(
          loadingFlashes2.length,
          0,
          `Flashed 'Loading workouts' on Coach -> Workouts: ${JSON.stringify(loadingFlashes2)}`
        );
      } finally {
        await context.close();
      }
    });

    console.log("\nAll 7 Playwright regression tests passed!");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("\nRegression suite failed:", err);
  process.exit(1);
});
