import { expect, test } from "@playwright/test";
import { fail, fakeApi, FIRSTKNOCK, signIn } from "./helpers";

const OPTIONS = { territories: {}, metros: ["Peninsula, CA"], categories: ["Auto Services", "Restaurant & Café"], profiles: ["Security"],
  stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"], trades: [] };
// Discover ids come from OpenStreetMap and contain a slash: this is what broke "Add to pipeline".
const PROSPECTS = [
  { id: "node/101", name: "KY's Auto Repair", category: "Auto Services", phone: "+1-650-364-7766", website: "", address: "2633 El Camino Real", score: 100, heat: "Hot", insight: "No website.", lat: 37.47, lon: -122.21 },
  { id: "way/202", name: "Lynn Auto Machine", category: "Auto Services", phone: "", website: "", address: "1428 El Camino Real", score: 95, heat: "Hot", insight: "No website.", lat: 37.48, lon: -122.22 },
  { id: "node/303", name: "Primo Auto Service", category: "Auto Services", phone: "", website: "primo.example", address: "1612 El Camino Real", score: 80, heat: "Warm", insight: "", lat: 37.49, lon: -122.23 },
];

async function discoverPage(page: import("@playwright/test").Page) {
  const saved: string[] = [];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/discover": () => ({ area: "Peninsula, CA", count: PROSPECTS.length, prospects: PROSPECTS, limited: false }),
    "GET /v1/pipeline": () => ({ count: saved.length, entries: [] }),
    "PUT /v1/pipeline/*": (c) => { saved.push(decodeURIComponent(c.path.replace("/v1/pipeline/", ""))); return { prospect_id: saved.at(-1) }; },
  });
  await page.goto(`${FIRSTKNOCK}/discover/`);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("KY's Auto Repair")).toBeVisible();
  return { calls, saved };
}

test("Discover: add picked leads (ids with a slash) to the pipeline", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const { calls, saved } = await discoverPage(page);
  const boxes = page.locator(".lead-table input[type=checkbox]");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole("button", { name: /Add 2 to pipeline/ }).click();
  await expect(page.getByText("Added 2 to My Pipeline.")).toBeVisible();
  expect(saved).toEqual(["node/101", "way/202"]);
  // The id travels escaped, so the API sees one path segment.
  expect(calls.filter((c) => c.method === "PUT").map((c) => c.path)).toEqual(["/v1/pipeline/node%2F101", "/v1/pipeline/way%2F202"]);
});

test("Discover on a phone: one card per lead, checkbox and name visible", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await signIn(context, { pro: true });
  const page = await context.newPage();
  await discoverPage(page);
  await expect(page.locator(".lead-table thead")).toBeHidden();
  const card = page.locator(".lead-table tbody tr").first();
  const box = await card.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390); // no sideways scrolling
  await expect(card.locator("input[type=checkbox]")).toBeVisible();
  await expect(card.getByText("KY's Auto Repair")).toBeVisible();
  await context.close();
});

test("A server error reads as plain advice, not 'Not Found'", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/discover": () => ({ area: "Peninsula, CA", count: 1, prospects: PROSPECTS.slice(0, 1), limited: false }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "PUT /v1/pipeline/*": () => fail(404, "Not Found"),
  });
  await page.goto(`${FIRSTKNOCK}/discover/`);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.locator(".lead-table input[type=checkbox]").first().check();
  await page.getByRole("button", { name: /Add 1 to pipeline/ }).click();
  await expect(page.getByText(/didn't go through/)).toBeVisible();
  await expect(page.getByText("Not Found", { exact: true })).toHaveCount(0);
});

test("Saved route: check off a stop logs the visit on the lead and ticks the stop", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const route = {
    id: 7, name: "Sat · Redwood City", start: null, visits: {} as Record<string, { outcome: string; at: string }>,
    stops: PROSPECTS.map((p) => ({ id: p.id, name: p.name, address: p.address, lat: p.lat, lon: p.lon })),
  };
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes/7": () => route,
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: decodeURIComponent(c.path.split("/").pop()!), ...(c.body as object) }),
    "POST /v1/routes/7/visit": (c) => {
      const b = c.body as { stop_id: string; outcome: string };
      route.visits[b.stop_id] = { outcome: b.outcome, at: new Date().toISOString() };
      return route;
    },
  });
  await page.route("**/tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto(`${FIRSTKNOCK}/routes/view/?id=7`);
  await expect(page.getByRole("heading", { name: "Sat · Redwood City" })).toBeVisible();
  await page.getByRole("group", { name: "Log a visit at KY's Auto Repair" }).getByRole("button", { name: "Talked to owner" }).click();
  await expect(page.getByText(/Talked to owner ·/)).toBeVisible();
  await expect(page.getByText("1 / 3")).toBeVisible();
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.path).toBe("/v1/pipeline/node%2F101");
  expect(put.body).toMatchObject({ outcome: "Talked to owner", stage: "Contacted" });
  expect(calls.find((c) => c.path === "/v1/routes/7/visit")!.body).toEqual({ stop_id: "node/101", outcome: "Talked to owner" });
  await expect(page.getByRole("dialog", { name: "Quick note for KY's Auto Repair" })).toBeVisible();   // someone answered: jot it down
  await page.getByRole("dialog").getByRole("button", { name: "Not now" }).first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Saved route: Skip can move the lead's follow-up to tomorrow before taking the stop off", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const route = {
    id: 7, name: "Sat · Redwood City", start: null, visits: {} as Record<string, { outcome: string; at: string }>,
    stops: PROSPECTS.map((p) => ({ id: p.id, name: p.name, address: p.address, lat: p.lat, lon: p.lon })),
  };
  const lead = { prospect_id: "node/101", name: "KY's Auto Repair", category: "Auto Services", stage: "Contacted", note: "Owner in Tuesdays",
    next_follow_up: "2026-01-02", outcome: "Come back", address: "2633 El Camino Real" };
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes/7": () => route,
    "GET /v1/pipeline": () => ({ count: 1, entries: [lead] }),
    "PUT /v1/pipeline/*": (c) => ({ ...lead, ...(c.body as object) }),
    "PUT /v1/routes/7": (c) => Object.assign(route, c.body as object),
  });
  await page.route("**/tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto(`${FIRSTKNOCK}/routes/view/?id=7`);
  await page.getByRole("group", { name: "Log a visit at KY's Auto Repair" }).getByRole("button", { name: "Skip" }).click();
  const skip = page.getByRole("group", { name: "Skip KY's Auto Repair" });
  await expect(skip.getByRole("button", { name: "Next week" })).toBeVisible();
  await skip.getByRole("button", { name: "Tomorrow" }).click();
  await expect(page.getByText("KY's Auto Repair")).toHaveCount(0);
  const d = new Date(); d.setDate(d.getDate() + 1);
  const put = calls.find((c) => c.method === "PUT" && c.path === "/v1/pipeline/node%2F101")!;
  expect(put.body).toMatchObject({ next_follow_up: d.toLocaleDateString("en-CA"), stage: "Contacted", outcome: "Come back" });
  expect((put.body as { note: string }).note).toMatch(/^\d{4}-\d{2}-\d{2} · Skipped on route "Sat · Redwood City", follow up .+\nOwner in Tuesdays$/);
  expect(put.body).not.toHaveProperty("address");   // the address and map spot stay as they are
  const routePut = calls.find((c) => c.method === "PUT" && c.path === "/v1/routes/7")!;
  expect((routePut.body as { stops: { id: string }[] }).stops.map((s) => s.id)).toEqual(["way/202", "node/303"]);
  // A stop that isn't a saved lead: Skip just takes it off.
  await page.getByRole("group", { name: "Log a visit at Lynn Auto Machine" }).getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("group", { name: "Skip Lynn Auto Machine" }).getByRole("button", { name: "Tomorrow" })).toHaveCount(0);
  await page.getByRole("group", { name: "Skip Lynn Auto Machine" }).getByRole("button", { name: "Skip" }).click();
  await expect(page.getByText("Lynn Auto Machine")).toHaveCount(0);
});

test("Saved route: a phone without the Google Maps app can switch to 4-stop links, and it's remembered", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const stops = [1, 2, 3, 4, 5].map((i) => ({ id: `s${i}`, name: `Stop ${i}`, address: `${i} Main St`, lat: 37.4 + i / 100, lon: -122.2 }));
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes/7": () => ({ id: 7, name: "Five stops", start: null, visits: {}, stops }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
  });
  await page.route("**/tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto(`${FIRSTKNOCK}/routes/view/?id=7`);
  const maps = page.getByRole("link", { name: /in Google Maps/ });
  await expect(maps).toHaveCount(1);
  expect(new URL((await maps.getAttribute("href"))!).searchParams.get("waypoints")!.split("|")).toHaveLength(4);
  await page.getByLabel(/No Google Maps app on this phone/).check();
  await expect(maps).toHaveCount(2);
  await expect(page.getByRole("link", { name: "🧭 Open in Google Maps · part 1 of 2" })).toBeVisible();
  const first = new URL((await maps.first().getAttribute("href"))!).searchParams;
  expect(first.get("waypoints")!.split("|")).toHaveLength(3);   // the browser's limit
  expect(first.get("origin")).toBeNull();
  await page.reload();
  await expect(maps).toHaveCount(2);
});

test("My Pipeline: importing a FirstKnock-style CSV fills the Address box and skips leads you already have", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/pipeline": () => ({ entries: [
      { prospect_id: "import-alpha", name: "Alpha Cafe", category: "Knock first", stage: "Contacted", note: "ADT list · 10 Oak St, Redwood City 94061 · Contact: Al",
        next_follow_up: null, outcome: "Come back" },
      { prospect_id: "node/9", name: "Beta Shop", category: "Retail", stage: "New lead", note: "", next_follow_up: null, outcome: "", address: "5 Elm St, Menlo Park" },
    ] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  const csv = [
    "prospect_id,name,category,stage,note,address,phone",
    'import-alpha,Alpha Cafe,Knock first,Contacted,"ADT list · 10 Oak St, Redwood City 94061 · Contact: Al",,',
    'import-beta-shop,Beta Shop,Knock first,New lead,"ADT list · 5 Elm St, Menlo Park · Contact: Bo",,',
    'import-gamma,Gamma Co,Knock first,New lead,ADT list,"9 Pine Ave, Palo Alto 94301",(650) 555-0199',
  ].join("\n");
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "📥 Import a list" }).click();
  await page.getByLabel("CSV file of leads").setInputFiles({ name: "pipeline.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("Imported 2 leads. Skipped 1 already in your pipeline: Beta Shop.")).toBeVisible();
  const puts = calls.filter((c) => c.method === "PUT");
  expect(puts.map((p) => p.path)).toEqual(["/v1/pipeline/import-alpha", "/v1/pipeline/import-gamma"]);
  // The lead's own id: updated, its outcome kept, the address taken from the note.
  expect(puts[0].body).toMatchObject({ address: "10 Oak St, Redwood City 94061", outcome: "Come back", stage: "Contacted" });
  expect(puts[0].body).not.toHaveProperty("phone");
  expect(puts[1].body).toMatchObject({ address: "9 Pine Ave, Palo Alto 94301", phone: "(650) 555-0199", outcome: "" });
});

test("My Pipeline: find duplicate cards and merge them; pick several leads and remove them together", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const lead = (id: string, name: string, extra: object = {}) =>
    ({ prospect_id: id, name, category: "Restaurant", stage: "New lead", note: "", next_follow_up: null, outcome: "", ...extra });
  let entries = [
    lead("node/1", "Deedee's", { address: "341 Lafayette St, Santa Clara", updated_at: "2026-11-01T00:00:00Z" }),
    lead("osm-node-1", "deedee's", { note: "2026-11-30 · Visit: Talked to owner", stage: "Contacted", updated_at: "2026-11-30T00:00:00Z" }),
    lead("node/2", "Tony's Pizza", { address: "1 Main St, Redwood City" }),
    lead("node/3", "Tony's Pizza", { address: "99 Elm St, Menlo Park" }),   // a second location, not a duplicate
    lead("node/4", "Old Lead A", { stage: "Passed" }),
    lead("node/5", "Old Lead B", { stage: "Passed" }),
  ];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/pipeline": () => ({ entries }),
    "POST /v1/pipeline-merge": (c) => {
      const b = c.body as { keep: string; drop: string[] };
      const kept = { ...entries.find((e) => e.prospect_id === b.keep)!, address: "341 Lafayette St, Santa Clara" };
      entries = entries.filter((e) => !b.drop.includes(e.prospect_id));
      return { entry: kept, removed: b.drop };
    },
    "DELETE /v1/pipeline/*": (c) => { entries = entries.filter((e) => e.prospect_id !== decodeURIComponent(c.path.split("/").pop()!)); return { ok: true }; },
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "🔁 1 duplicate" }).click();
  await expect(page.getByText("1 business has more than one card")).toBeVisible();
  // The card touched last is kept by default; the rep can pick the other.
  await expect(page.getByRole("radio").nth(1)).toBeChecked();
  await page.getByRole("radio").first().check();
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByText("No duplicates left.")).toBeVisible();
  expect(calls.find((c) => c.path === "/v1/pipeline-merge")!.body).toEqual({ keep: "node/1", drop: ["osm-node-1"] });
  await expect(page.getByRole("button", { name: /duplicate/ })).toHaveCount(0);

  page.on("dialog", (d) => d.accept());
  await page.getByLabel("Pick Old Lead A").check();
  await page.getByLabel("Pick Old Lead B").check();
  await page.getByRole("region", { name: "Picked leads" }).getByRole("button", { name: "Remove 2" }).click();
  await expect(page.getByText("Removed 2 leads.")).toBeVisible();
  expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/v1/pipeline/node%2F4", "/v1/pipeline/node%2F5"]);
  await expect(page.getByRole("region", { name: "Picked leads" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Old Lead A" })).toHaveCount(0);
});

test("My Pipeline: save an email on a lead; ✉️ opens the mail app and logs the email with a follow-up", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/pipeline": () => ({ email_ok: true, entries: [
      { prospect_id: "node/1", name: "Tenzai", category: "Office", stage: "New lead", note: "Build-out", next_follow_up: null, outcome: "",
        email: "press@tenzai.example" },
      { prospect_id: "node/2", name: "MoonTea", category: "Cafe", stage: "Contacted", note: "", next_follow_up: null, outcome: "" },
    ] }),
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: decodeURIComponent(c.path.split("/").pop()!), ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  // Don't actually leave for a mail app in the test.
  await page.evaluate(() => document.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest('a[href^="mailto:"]')) e.preventDefault(); }, true));
  const mail = page.getByRole("link", { name: "✉️ press@tenzai.example" });
  await expect(mail).toHaveAttribute("href", "mailto:press@tenzai.example");
  await mail.click();
  await expect(page.getByRole("dialog", { name: "Quick note for Tenzai" })).toBeVisible();
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.body).toMatchObject({ outcome: "Emailed", stage: "Contacted", email: "press@tenzai.example" });
  expect((put.body as { note: string }).note).toMatch(/^\d{4}-\d{2}-\d{2} · Emailed press@tenzai\.example\nBuild-out$/);
  await page.getByRole("dialog").getByRole("button", { name: "Not now" }).first().click();

  const moon = page.locator(".card", { hasText: "MoonTea" });
  await moon.getByLabel("Email").fill("moontea@example.com");
  await moon.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.method === "PUT").length).toBe(2);
  expect(calls.filter((c) => c.method === "PUT")[1].body).toMatchObject({ email: "moontea@example.com" });
  await expect(page.getByRole("link", { name: "✉️ moontea@example.com" })).toBeVisible();
});

test("Route: add a category to today's picks, and it's picked again next time with the due follow-ups", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const e = (id: string, name: string, category: string, next_follow_up: string | null) =>
    ({ prospect_id: id, name, category, stage: "New lead", note: "", next_follow_up, address: `${id} Main St, Redwood City, CA 94063` });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 4, entries: [
      e("1", "Due Diner", "Restaurant", "2026-01-01"),
      e("2", "Knock Co", "Knock first", null),
      e("3", "Knock Two", "Knock first", null),
      e("4", "Later Labs", "Skip", null),
    ] }),
  });
  await page.goto(`${FIRSTKNOCK}/route/`);
  const box = (name: string) => page.getByRole("checkbox", { name });
  await expect(box("Due Diner")).toBeChecked();
  await expect(box("Knock Co")).not.toBeChecked();
  await page.getByLabel("Add a category to today's route").selectOption("Knock first");
  await expect(box("Knock Co")).toBeChecked();
  await expect(box("Knock Two")).toBeChecked();
  await expect(box("Later Labs")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Build route (3)" })).toBeVisible();
  // Next visit: the due follow-ups and "Knock first" are picked on their own.
  await page.reload();
  await expect(box("Knock Co")).toBeChecked();
  await expect(box("Due Diner")).toBeChecked();
  await page.getByRole("button", { name: "None" }).click();
  await page.getByRole("button", { name: "📅 Today" }).click();
  await expect(page.getByRole("button", { name: "Build route (3)" })).toBeVisible();
  // Taking the category off unpicks its leads but keeps the due ones.
  await page.getByRole("button", { name: "Take Knock first off" }).click();
  await expect(box("Knock Co")).not.toBeChecked();
  await expect(box("Due Diner")).toBeChecked();
});

test("Saved route: after talking to the owner, hold 🎤 and say it; the AI writes the note and sets the follow-up", async ({ page, context }) => {
  await signIn(context, { pro: true });
  // The phone's speech-to-text, faked: says one sentence while the button is held, stops when it's let go.
  await context.addInitScript(() => {
    class FakeRecognition {
      continuous = false; interimResults = false; lang = "";
      onresult: ((e: unknown) => void) | null = null; onend: (() => void) | null = null; onerror: ((e: unknown) => void) | null = null;
      start() {
        setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "talked to Ken the owner they use Square come back next Tuesday with pricing" }], { isFinal: true })] }), 30);
      }
      stop() { setTimeout(() => this.onend?.(), 10); }
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
  });
  const today = new Date().toLocaleDateString("en-CA");
  const d = new Date(); d.setDate(d.getDate() + 7);
  const nextWeek = d.toLocaleDateString("en-CA");
  const route = {
    id: 7, name: "Sat · Redwood City", start: null, visits: {} as Record<string, { outcome: string; at: string }>,
    stops: PROSPECTS.map((p) => ({ id: p.id, name: p.name, address: p.address, lat: p.lat, lon: p.lon })),
  };
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes/7": () => route,
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: decodeURIComponent(c.path.split("/").pop()!), ...(c.body as object) }),
    "POST /v1/routes/7/visit": (c) => {
      const b = c.body as { stop_id: string; outcome: string };
      route.visits[b.stop_id] = { outcome: b.outcome, at: new Date().toISOString() };
      return route;
    },
    "POST /v1/notes/tidy": () => ({ ask_for: "Ken, owner", best_time: "", using_now: "Square", next_step: "Bring pricing",
      follow_up: nextWeek, note: "Open to a look at pricing." }),
  });
  await page.route("**/tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto(`${FIRSTKNOCK}/routes/view/?id=7`);
  await page.getByRole("group", { name: "Log a visit at KY's Auto Repair" }).getByRole("button", { name: "Talked to owner" }).click();
  const sheet = page.getByRole("dialog", { name: "Quick note for KY's Auto Repair" });
  const mic = sheet.getByRole("button", { name: /Hold and say what happened/ });
  await mic.hover();
  await page.mouse.down();
  await expect(sheet.getByRole("button", { name: /Listening/ })).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: /What you said/ })).toHaveValue(/talked to Ken the owner/);
  await page.mouse.up();
  await expect(sheet.getByRole("textbox", { name: "Ask for" })).toHaveValue("Ken, owner");     // written up as soon as they let go
  await expect(sheet.getByRole("textbox", { name: "Using now" })).toHaveValue("Square");
  await expect(sheet.getByLabel("Follow up on")).toHaveValue(nextWeek);
  const asked = calls.find((c) => c.path === "/v1/notes/tidy")!.body as Record<string, unknown>;
  expect(asked).toMatchObject({ business: "KY's Auto Repair", today, text: expect.stringContaining("come back next Tuesday") });
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const saved = calls.filter((c) => c.method === "PUT").at(-1)!.body as Record<string, string>;
  expect(saved.next_follow_up).toBe(nextWeek);
  expect(saved.note).toMatch(new RegExp(`^${today} · Note: Open to a look at pricing\\. · Ask for: Ken, owner · Uses: Square · Next: Bring pricing\n${today} · Visit: Talked to owner`));
});

test("An expired sign-in is renewed and the request retried, not shown as an error", async ({ page, context }) => {
  const user = await signIn(context, { pro: true });
  const now = Math.floor(Date.now() / 1000);
  // Supabase's token endpoint hands back a fresh session.
  await context.route("https://e2e.supabase.co/auth/v1/token**", (r) => r.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ access_token: "fresh.token.x", refresh_token: "r2", expires_in: 3600, expires_at: now + 3600, token_type: "bearer", user }) }));
  let first = true;
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/stats": () => {
      if (first) { first = false; return fail(401, "Your session expired. Sign in again."); }
      return { today: { doors: 3, answered: 1, wins: 0, answer_rate: 33, close_rate: 0 }, week: { doors: 3, answered: 1, wins: 0, answer_rate: 33, close_rate: 0 },
        period: { doors: 3, answered: 1, wins: 0, answer_rate: 33, close_rate: 0 }, days: 28, by_day: [], outcomes: { "Not home": 2, "Talked to owner": 1, "Come back": 0, "Not interested": 0 } };
    },
  });
  await page.goto(`${FIRSTKNOCK}/stats/`);
  await expect(page.locator(".stat").first()).toContainText("3");
  await expect(page.getByText(/session expired/i)).toHaveCount(0);
});

const FEED_ITEM = (o: object) => ({
  id: "permit-1", key: "k1", group: "building", source: "permits", source_label: "Building permit", name: "Verve Coffee",
  address: "101 University Ave, Palo Alto", city: "Palo Alto", date: "2026-11-20", date_label: "Filed", step: 2, stage: "Under construction",
  opens: "Opens ~Feb–May 2027", sqft: 2400, ask_for: "", contractor: "Acme Builders", value: 250000, phone: "", detail: "TI for a cafe",
  category: "Build-out (TI)", link: "https://maps.example/1", pitch: "Alarm", opener: "Congrats on the new space!", note: "TI filed", score: 90, ...o,
});
const FEED: Record<string, object[]> = {
  permits: [FEED_ITEM({})],
  licenses: [FEED_ITEM({ id: "abc-7", key: "k2", group: "opening", source: "licenses", source_label: "Liquor license", name: "Tacos Uno",
    step: 3, stage: "Liquor license pending", opens: "Opens in ~1–3 months", sqft: null, contractor: "", value: null, ask_for: "Maria Lopez",
    date: null, address: "5 Main St, Menlo Park" })],
  map: [FEED_ITEM({ id: "osm-node/5", key: "k3", group: "opening", source: "map", source_label: "New on the map", name: "Glow Salon",
    step: 4, stage: "Just opened", opens: "Open now", sqft: null, contractor: "", value: null, date: "2026-11-28" })],
};

test("Today: leads sorted into Opening / Moving / Building out, new since last time, add to pipeline", async ({ page, context }) => {
  await signIn(context, { pro: true });
  // Last visit saw the permit and the license, not the new salon.
  await context.addInitScript(() => localStorage.setItem("fk.today.seen", JSON.stringify({ keys: ["k1", "k2"], at: "2026-11-29T15:00:00Z" })));
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/today": (_c, route) => {
      const source = new URL(route.request().url()).searchParams.get("source")!;
      if (source === "news") return fail(503, "News search isn't responding.");
      return { source, count: FEED[source].length, items: FEED[source], limited: false, covered: source === "permits" ? ["Palo Alto"] : null };
    },
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: decodeURIComponent(c.path.replace("/v1/pipeline/", "")) }),
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.getByText("1 new since you last looked")).toBeVisible();
  await expect(page.locator(".tg.opening b")).toHaveText("2");
  await expect(page.locator(".tg.building b")).toHaveText("1");
  await expect(page.getByText(/Couldn't load news/)).toBeVisible();
  const salon = page.locator(".today-card", { hasText: "Glow Salon" });
  await expect(salon.locator(".tag.new")).toBeVisible();
  await expect(page.locator(".today-card").first()).toContainText("Glow Salon");   // new ones first
  const verve = page.locator(".today-card", { hasText: "Verve Coffee" });
  await expect(verve).toContainText("Under construction · Opens ~Feb–May 2027");
  await expect(verve).toContainText("2,400 sq ft");
  await expect(page.locator(".today-card", { hasText: "Tacos Uno" })).toContainText("Ask for Maria Lopez");
  await page.locator(".tg.building").click();
  await expect(page.locator(".today-card")).toHaveCount(1);
  await verve.getByRole("button", { name: "Add to pipeline" }).click();
  await expect(verve.getByText("✓ In your pipeline")).toBeVisible();
  expect(calls.find((c) => c.method === "PUT")!.path).toBe("/v1/pipeline/permit-1");
});

test("Near me: Discover searches around the rep, nearest first", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.4443, longitude: -122.1598 });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/discover": () => ({ area: "1 mile of you", count: 2, limited: false, prospects: [
      { ...PROSPECTS[0], miles: 0.42 }, { ...PROSPECTS[1], miles: 0.05 }] }),
  });
  await page.goto(`${FIRSTKNOCK}/discover/`);
  await page.getByRole("button", { name: "📍 Near me" }).click();
  await expect(page.getByText("Businesses in 1 mile of you")).toBeVisible();
  const first = page.locator("tbody tr").first();
  await expect(first).toContainText("Lynn Auto Machine");   // nearest first
  await expect(first).toContainText("here");
  expect(calls.filter((c) => c.path === "/v1/discover")).toHaveLength(1);
});

test("Near me: Today uses the cities around the rep", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.4443, longitude: -122.1598 });
  const asked: string[] = [];
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/near": () => ({ label: "Near me", cities: [{ city: "Palo Alto", miles: 0 }, { city: "Menlo Park", miles: 0.4 }] }),
    "GET /v1/today": (_c, route) => {
      const u = new URL(route.request().url());
      asked.push(u.searchParams.get("cities")!);
      const source = u.searchParams.get("source")!;
      return { source, count: (FEED[source] ?? []).length, items: FEED[source] ?? [], limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await page.getByLabel("Territory").selectOption("near");
  await expect(page.getByRole("button", { name: "↻ Update location" })).toBeVisible();
  await expect.poll(() => asked.at(-1)).toBe("Palo Alto, Menlo Park");
  await expect(page.getByLabel("Territory")).toContainText("Near me (Palo Alto, Menlo Park)");
});

test("Near me: switches right away, and an hour-old location is refreshed on the next visit", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3177, longitude: -121.9695 });
  // Last used near me 3 hours ago, back home in Palo Alto.
  await context.addInitScript(() => {
    localStorage.setItem("fk.territory", "near");
    localStorage.setItem("fk.today.near", JSON.stringify({ cities: ["Palo Alto"], lat: 37.44, lon: -122.16, at: Date.now() - 3 * 3600_000 }));
  });
  const asked: string[] = [];
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/near": () => ({ label: "Near me", cities: [{ city: "Campbell", miles: 0.5 }, { city: "San Jose", miles: 1.2 }] }),
    "GET /v1/today": (_c, route) => {
      const u = new URL(route.request().url());
      asked.push(u.searchParams.get("cities")!);
      return { source: u.searchParams.get("source"), count: 0, items: [], limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.getByLabel("Territory")).toContainText("Near me (Campbell, San Jose)");   // refreshed without asking
  await expect.poll(() => asked.at(-1)).toBe("Campbell, San Jose");
  // Picking another territory and then Near me again: the picker shows Near me at once, no old-territory loads.
  await page.getByLabel("Territory").selectOption({ index: 1 });
  await expect.poll(() => asked.at(-1)).not.toBe("Campbell, San Jose");
  asked.length = 0;
  await page.getByLabel("Territory").selectOption("near");
  await expect(page.getByLabel("Territory")).toHaveValue("near");
  await expect.poll(() => asked.at(-1)).toBe("Campbell, San Jose");   // still fresh: no new location lookup needed
});

test("Today: route the closest 10 (the stop count is remembered)", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3177, longitude: -121.9695 });
  await context.addInitScript(() => localStorage.setItem("fk.territory", "San Jose / South Bay"));
  // 14 mapped leads, the i-th one i blocks east of the rep.
  const leads = Array.from({ length: 14 }, (_, i) => FEED_ITEM({ id: `osm-node/${i}`, key: `m${i}`, group: "opening", source: "map",
    source_label: "New on the map", name: `Shop ${i}`, address: `${i} Main St, Campbell`, lat: 37.3177, lon: -121.9695 + (i + 1) * 0.002 }));
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/today": (_c, route) => {
      const source = new URL(route.request().url()).searchParams.get("source")!;
      const items = source === "map" ? leads : [];
      return { source, count: items.length, items, limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.getByRole("button", { name: "📍 Route the closest 15" })).toBeVisible();   // the default
  await page.getByLabel("How many stops").selectOption("10");
  await page.getByRole("button", { name: "📍 Route the closest 10" }).click();
  await expect(page).toHaveURL(/\/route\/\?from=picked/);
  for (const i of [0, 4, 9]) await expect(page.getByText(`Shop ${i}`, { exact: true }).first()).toBeVisible();   // the 10 closest
  await expect(page.getByText("Shop 10", { exact: true })).toHaveCount(0);                      // the 11th closest isn't on it
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.getByRole("button", { name: "📍 Route the closest 10" })).toBeVisible();   // remembered
});

test("Spots: in a shopping center, the storefront's address beats the house behind it, and the sign adds the unit", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3230, longitude: -122.0100, accuracy: 12 });
  await page.route("https://nominatim.openstreetmap.org/**", (route) => {
    const poi = new URL(route.request().url()).searchParams.get("layer") === "poi";
    const body = poi
      ? { lat: "37.32305", lon: "-122.01010", address: { house_number: "10045", road: "East Estates Drive", city: "Cupertino" } }   // the shop, ~10 m away
      : { lat: "37.32390", lon: "-122.01080", address: { house_number: "19541", road: "Richwood Drive", city: "Cupertino" } };   // the house behind
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/spots": () => ({ spots: [], sign_reader: true, kinds: {} }),
    "POST /v1/spots/read-sign": () => ({ broker_name: "", broker_company: "", broker_phone: "", broker_email: "", address: "Unit 5",
      note: "Windows papered over", kind: "vacant" }),
  });
  await page.goto(`${FIRSTKNOCK}/spots/`);
  await page.getByRole("button", { name: "📍 Spot a vacancy here" }).click();
  await expect(page.getByLabel("Address")).toHaveValue("10045 East Estates Drive");
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  await page.getByLabel(/Photo of the sign/).setInputFiles({ name: "sign.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByLabel("Address")).toHaveValue("10045 East Estates Drive, Unit 5");
});

test("Spots: a spot with no street number says it isn't watched; Edit adds the number and it's watched", async ({ page, context }) => {
  await signIn(context, { pro: true });
  let spots: Record<string, unknown>[] = [{ id: 7, address: "East Estates Drive", city: "Cupertino", lat: 37.32, lon: -122.01, kind: "vacant",
    note: "Unit 10065", broker_name: null, broker_company: null, broker_phone: null, broker_email: null, status: "watching", matches: [],
    created_at: "2026-11-30T18:00:00Z" }];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/spots": () => ({ spots, sign_reader: true, kinds: {} }),
    "POST /v1/spots/check": () => ({ new: [] }),
    "PUT /v1/spots/7": (c) => { spots = [{ ...spots[0], ...(c.body as object) }]; return spots[0]; },
  });
  await page.goto(`${FIRSTKNOCK}/spots/`);
  await expect(page.getByText(/Not watching: there's no street number/)).toBeVisible();
  await page.getByRole("button", { name: "Add the number" }).click();
  await page.getByLabel("Address", { exact: true }).fill("10065 East Estates Drive");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Watching 10065 East… in Cupertino/)).toBeVisible();
  expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({ address: "10065 East Estates Drive", city: "Cupertino" });
  expect(calls.filter((c) => c.path === "/v1/spots/check").length).toBeGreaterThan(0);   // re-checked right after the fix
});

test("Spots: log a for-lease building from the sidewalk, read the sign, see a tenant show up", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.4443, longitude: -122.1598 });
  await page.route("https://nominatim.openstreetmap.org/**", (route) => route.fulfill({
    status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify({ address: { house_number: "101", road: "University Avenue", city: "Palo Alto" } }),
  }));
  const spots: Record<string, unknown>[] = [];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/spots": () => ({ spots, sign_reader: true, kinds: {} }),
    "POST /v1/spots/check": () => ({ new: [] }),
    "POST /v1/spots/read-sign": () => ({ broker_name: "Dana Kim", broker_company: "Cornish & Carey", broker_phone: "650-555-0100",
      broker_email: "", note: "2,400 sf", kind: "for_lease" }),
    "POST /v1/spots": (c) => {
      spots.push({ ...(c.body as object), id: 1, status: "tenant_found", created_at: "2026-11-30T18:00:00Z",
        matches: [{ key: "permit:9", source: "Building permit", title: "Verve Coffee", detail: "Build-out (TI) · Plan Check", date: "2026-11-30",
          link: "", found_on: new Date().toLocaleDateString("en-CA") }] });
      return spots[0];
    },
  });
  await page.goto(`${FIRSTKNOCK}/spots/`);
  await page.getByRole("button", { name: "📍 Spot a vacancy here" }).click();
  await expect(page.getByLabel("Address")).toHaveValue("101 University Avenue");
  await expect(page.getByLabel("City")).toHaveValue("Palo Alto");
  // A tiny real JPEG so the browser can shrink it.
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  await page.getByLabel("Photo of the sign").setInputFiles({ name: "sign.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByLabel("Phone")).toHaveValue("650-555-0100");
  await expect(page.getByLabel("Broker / agent")).toHaveValue("Dana Kim");
  await page.getByRole("button", { name: "Save spot" }).click();
  await expect(page.getByText(/Spot saved/)).toBeVisible();
  expect(calls.find((c) => c.method === "POST" && c.path === "/v1/spots")!.body).toMatchObject({
    address: "101 University Avenue", city: "Palo Alto", broker_phone: "650-555-0100", lat: 37.4443, kind: "for_lease" });
  await page.getByRole("tab", { name: /Tenant found/ }).click();
  const card = page.locator(".spot-card");
  await expect(card).toContainText("Building permit: Verve Coffee");
  await expect(card.getByRole("link", { name: "📞 Call 650-555-0100" })).toHaveAttribute("href", "tel:650-555-0100");
});

test("Today: search, filters and Show more", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const many = Array.from({ length: 45 }, (_, n) => FEED_ITEM({ id: `osm-node/${n}`, key: `m${n}`, group: "opening", source: "map",
    source_label: "New on the map", name: `Shop ${n}`, category: n % 3 ? "cafe" : "fuel", city: n % 2 ? "Cupertino" : "San Jose",
    step: 4, stage: "Just opened", date: "2026-11-25", score: n % 3 ? 80 : 30 }));
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/today": (_c, route) => {
      const source = new URL(route.request().url()).searchParams.get("source")!;
      const items = source === "map" ? many : source === "permits" ? FEED.permits : [];
      return { source, count: items.length, items, limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.getByText("46 leads")).toBeVisible();
  await expect(page.locator(".today-card")).toHaveCount(30);                // first page
  await page.getByRole("button", { name: /Show more/ }).click();
  await expect(page.locator(".today-card")).toHaveCount(46);
  await page.getByLabel("Search leads").fill("verve");
  await expect(page.locator(".today-card")).toHaveCount(1);
  await page.getByLabel("Search leads").fill("");
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("Type of business").selectOption("fuel");
  await expect(page.getByText("15 of 46 leads")).toBeVisible();
  await page.getByLabel("Fit for").selectOption("50");                      // fuel scored 30 here: nothing left
  await expect(page.getByText("No leads match these filters.")).toBeVisible();
  await expect(page.locator(".active-filters")).toContainText("fuel ✕");
  await page.getByRole("button", { name: "Clear all" }).click();
  await page.getByRole("button", { name: /^Cupertino/ }).click();
  await expect(page.getByText("22 of 46 leads")).toBeVisible();
  await expect(page.locator(".tg.opening b")).toHaveText("22");              // group counts follow the filters
  // Remembered next time.
  await page.reload();
  await expect(page.getByText("22 of 46 leads")).toBeVisible();
});

test("Today: a city filter saved in another territory doesn't hide this one's leads", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.addInitScript(() => {
    localStorage.setItem("fk.today.filters", JSON.stringify({ sources: [], cities: ["Gilroy"], category: "", days: 0, fit: 0 }));
    localStorage.setItem("fk.today.seen", JSON.stringify({ keys: ["k1", "k2", "k3"], at: "2026-11-29T15:00:00Z" }));
  });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/today": (_c, route) => {
      const source = new URL(route.request().url()).searchParams.get("source")!;
      return { source, count: (FEED[source] ?? []).length, items: FEED[source] ?? [], limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/today/`);
  await expect(page.locator(".today-card")).toHaveCount(3);       // Gilroy isn't in this territory: dropped
  await expect(page.locator(".active-filters")).toHaveCount(0);
  await page.getByLabel("Only new").check();                      // nothing new: say so, and offer everything
  await expect(page.getByText("Nothing new since you last looked.")).toBeVisible();
  await page.getByRole("button", { name: "Show all 3" }).click();
  await expect(page.locator(".today-card")).toHaveCount(3);
});

test("FirstKnock opens on Today; a brand-new rep sets up there first", async ({ page, context }) => {
  await signIn(context, { pro: true, onboarded: false });
  const asked: string[] = [];
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/today": (_c, route) => {
      const u = new URL(route.request().url());
      asked.push(u.searchParams.get("cities")!);
      const source = u.searchParams.get("source")!;
      return { source, count: (FEED[source] ?? []).length, items: FEED[source] ?? [], limited: false, covered: null };
    },
  });
  await page.goto(`${FIRSTKNOCK}/`);
  await expect(page).toHaveURL(/\/today\/$/);
  await expect(page.getByRole("button", { name: "Show my leads →" })).toBeVisible();
  expect(asked).toHaveLength(0);                                  // nothing loads until they've picked a territory
  await page.getByRole("button", { name: "Show my leads →" }).click();
  await expect(page.locator(".today-card")).toHaveCount(3);
  await expect(page.getByRole("link", { name: "Trigger Leads" })).toHaveAttribute("href", "/leads/");
});

test("Route: ✨ Plan my day puts the most important stops first, with a reason each", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3177, longitude: -121.9695 });
  const at = (i: number) => ({ lat: 37.3177, lon: -121.9695 + i * 0.01 });
  const today = new Date().toLocaleDateString("en-CA");
  const ten = new Date(); ten.setHours(10, 30, 0, 0);
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/pipeline": () => ({ entries: [
      { prospect_id: "node/1", name: "Cold Cafe", category: "Restaurant", stage: "New lead", note: "", next_follow_up: null, outcome: "", ...at(1), address: "1 A St" },
      { prospect_id: "node/2", name: "Overdue Dental", category: "Dental", stage: "Contacted", note: "", next_follow_up: "2026-11-20", outcome: "Come back", ...at(2), address: "2 B St" },
      { prospect_id: "book-5", name: "Ana Ruiz", category: "Booked", stage: "Contacted", note: "", next_follow_up: today, outcome: "", ...at(3), address: "3 C St" },
    ] }),
    "GET /v1/bookings": () => ({ bookings: [{ id: 5, starts_at: ten.toISOString(), ends_at: ten.toISOString(), name: "Ana Ruiz", email: "a@x.com",
      phone: null, address: "3 C St", note: null, status: "booked", prospect_id: "book-5", created_at: "2026-11-30T10:00:00Z" }] }),
    "POST /v1/route-plan": () => ({ by: "ai", summary: "Ana's 10:30 visit first, then the overdue dentist nearby.", stops: [
      { id: "book-5", reason: "Booked for 10:30", tier: "must" },
      { id: "node/2", reason: "Follow-up 11 days overdue, said come back", tier: "high" },
      { id: "node/1", reason: "New cafe on the way back", tier: "normal" },
    ] }),
  });
  await page.goto(`${FIRSTKNOCK}/route/`);
  await page.getByLabel("Stops to plan").selectOption("5");
  await page.getByRole("button", { name: "✨ Plan my day" }).click();
  await expect(page.getByText("✨ Planned for you:")).toBeVisible();
  const items = page.locator(".route-list li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Ana Ruiz");
  await expect(items.nth(0)).toContainText("⏰ Booked for 10:30");
  await expect(items.nth(1)).toContainText("Overdue Dental");
  await expect(items.nth(1)).toContainText("⭐ Follow-up 11 days overdue");
  const body = calls.find((c) => c.path === "/v1/route-plan")!.body as { stops: number; start: object; candidates: { id: string; booking_time: string | null }[] };
  expect(body.stops).toBe(5);
  expect(body.start).toMatchObject({ lat: 37.3177, lon: -121.9695 });
  expect(body.candidates.find((c) => c.id === "book-5")!.booking_time).toBe("10:30");
  // Shortest drive instead: same stops, nearest-first order, reasons gone.
  await page.getByRole("button", { name: "Shortest drive instead" }).click();
  await expect(items.nth(0)).toContainText("Cold Cafe");
  await expect(page.locator(".plan-why")).toHaveCount(0);
});

test("Business profile: open one from Discover and see what's known, your history and what's at the address", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/discover": () => ({ area: "Peninsula, CA", count: 1, limited: false, prospects: [{ ...PROSPECTS[0], hours: "Mo-Sa 08:00-18:00",
      opener: "Congrats on 20 years!", why: "No website" }] }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
    "GET /v1/business": () => ({ entry: null, visits: [], quotes: [], spot: null, watchable: true, city: "Redwood City",
      activity: [{ key: "permit:1", source: "Building permit", title: "KY's Auto Repair", detail: "Build-out (TI) · Issued", date: "2026-11-20", link: "" }] }),
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: "node/101", ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/discover/`);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("link", { name: "KY's Auto Repair" }).click();
  await expect(page).toHaveURL(/\/business\/\?id=node%2F101/);
  await expect(page.getByRole("heading", { name: "KY's Auto Repair" })).toBeVisible();
  await expect(page.getByRole("link", { name: /📞 Call \+1-650-364-7766/ })).toHaveAttribute("href", "tel:+16503647766");
  await expect(page.getByText("Mo-Sa 08:00-18:00")).toBeVisible();
  await expect(page.getByText("“Congrats on 20 years!”")).toBeVisible();
  await expect(page.getByText(/Building permit:/)).toBeVisible();
  await page.getByRole("button", { name: "＋ Add to pipeline" }).click();
  await expect(page.getByRole("link", { name: "✓ In your pipeline" })).toBeVisible();
});

test("Discover: when the map servers are busy, older results show with a note instead of an error", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString();
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => OPTIONS,
    "GET /v1/discover": () => ({ area: "Peninsula, CA", count: PROSPECTS.length, prospects: PROSPECTS, limited: false, stale_since: threeHoursAgo }),
    "GET /v1/pipeline": () => ({ count: 0, entries: [] }),
  });
  await page.goto(`${FIRSTKNOCK}/discover/`);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("KY's Auto Repair")).toBeVisible();
  await expect(page.getByText(/map servers are busy right now, so these are the results from 3 hours ago/)).toBeVisible();
});
