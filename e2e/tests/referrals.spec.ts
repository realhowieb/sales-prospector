import { expect, test } from "@playwright/test";
import { fail, fakeApi, FIRSTKNOCK, PAYDAY, REFERRALS, signIn } from "./helpers";

test("FirstKnock Referrals tab: make a link for a customer, see a friend come in, mark the reward paid", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const referrers: Record<string, unknown>[] = [];
  let referrals: Record<string, unknown>[] = [];
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal", limits: {} }),
    "GET /v1/referral-profile": () => ({ display_name: "Howie", company: "Acme Solar", blurb: "" }),
    "GET /v1/referrers": () => ({ referrers, referrals, profile: { display_name: "Howie", company: "Acme Solar", blurb: "" }, free_active_links: 3 }),
    "POST /v1/referrers": (c) => {
      referrers.push({ id: 4, code: "abcdefghjk", active: true, created_at: "2026-11-30T10:00:00Z", ...(c.body as object) });
      return referrers[0];
    },
    "PUT /v1/referrals/*": (c) => {
      referrals = referrals.map((x) => ({ ...x, reward_status: (c.body as { reward_status: string }).reward_status, reward_paid_on: "2026-11-30" }));
      return referrals[0];
    },
  });
  // Opened from "Ask for referrals" (a Won lead or a Payday sale): the customer is filled in.
  await page.goto(`${FIRSTKNOCK}/referrals/?customer=Maria%20Lopez`);
  await expect(page.getByRole("navigation", { name: "My Pipeline" }).getByRole("link", { name: "Referrals" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Customer's name")).toHaveValue("Maria Lopez");
  await page.getByLabel("Reward for them").fill("$50 gift card");
  await page.getByRole("button", { name: "Make the link" }).click();
  await expect(page.getByLabel("Referral link for Maria Lopez")).toHaveValue(`${FIRSTKNOCK}/r/?c=abcdefghjk`);
  await expect(page.getByRole("link", { name: "💬 Text it" })).toHaveAttribute("href", /^sms:.*%2450%20gift%20card/);
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ customer_name: "Maria Lopez", reward: "$50 gift card" });
  // A friend signed up and was Won: the reward shows as owed until it's marked paid.
  referrals = [{ id: 12, referrer_id: 4, name: "Dan Wu", phone: "650-555-0101", email: null, address: null, note: null, prospect_id: "ref-12",
    reward_status: "owed", reward_paid_on: null, created_at: "2026-11-30T12:00:00Z", stage: "Won" }];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Rewards you owe" })).toBeVisible();
  await page.getByRole("button", { name: "Mark paid" }).click();
  await expect(page.getByText(/Reward paid/)).toBeVisible();
});

test("Referrals: a customer's friend leaves their details on FirstKnock's public page (no sign-in)", async ({ page }) => {
  const calls = await fakeApi(page, {
    "GET /v1/public/referral/abcdefghjk": () => ({ customer: "Maria", rep: "Howie", company: "Acme Solar", blurb: "Solar for homes on the Peninsula." }),
    "POST /v1/public/referral/abcdefghjk": () => ({ ok: true }),
  });
  await page.goto(`${FIRSTKNOCK}/r/?c=abcdefghjk`);
  await expect(page.getByRole("heading", { name: "Maria recommends Howie at Acme Solar" })).toBeVisible();
  await page.getByLabel("Your name").fill("Dan Wu");
  await page.getByLabel("Phone").fill("650-555-0101");
  const send = page.getByRole("button", { name: "Send my details" });
  await expect(send).toBeDisabled();                       // consent first
  await page.getByLabel(/OK for Howie at Acme Solar to contact me/).check();
  await send.click();
  await expect(page.getByRole("heading", { name: "Thanks, Dan!" })).toBeVisible();
  expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ name: "Dan Wu", phone: "650-555-0101", consent: true, website: "" });
});

test("Referrals: a broken link says so", async ({ page }) => {
  await fakeApi(page, {});
  await page.goto(`${FIRSTKNOCK}/r/?c=nope`);
  await expect(page.getByRole("heading", { name: "This link isn't working" })).toBeVisible();
});

test("referrals.hsfinest.com forwards to FirstKnock, keeping links customers already shared", async ({ page }) => {
  await page.route("https://firstknock.hsfinest.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<h1>FirstKnock</h1>" }));
  await page.goto(`${REFERRALS}/r/?c=abcdefghjk`);
  await expect(page).toHaveURL("https://firstknock.hsfinest.com/r/?c=abcdefghjk");
  await page.goto(`${REFERRALS}/?customer=Maria`);
  await expect(page).toHaveURL("https://firstknock.hsfinest.com/referrals/?customer=Maria");
});

test("My Pipeline: referral and booked leads are tagged and can be filtered by where they came from", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [
      { prospect_id: "ref-12", name: "Dan Wu", category: "Referral from Maria Lopez", stage: "New lead", note: "", next_follow_up: null, outcome: "" },
      { prospect_id: "book-5", name: "Ana Ruiz", category: "Booked: Free estimate", stage: "Contacted", note: "", next_follow_up: null, outcome: "" },
      { prospect_id: "node/101", name: "KY's Auto Repair", category: "Auto Services", stage: "New lead", note: "", next_follow_up: null, outcome: "" },
    ] }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/?source=referral`);
  await expect(page.locator(".card")).toHaveCount(1);                 // opened from the Referrals tab: referral leads only
  await expect(page.locator(".card").first().getByText("🤝 Referral")).toBeVisible();
  await page.getByRole("combobox", { name: /^From\b/ }).selectOption("All");   // not Category, whose "Referral from …" also says from
  await expect(page.locator(".card")).toHaveCount(3);
  await expect(page.getByText("📅 Booked", { exact: true }).last()).toBeVisible();
  await expect(page.locator(".card").filter({ hasText: "Dan Wu" }).getByRole("link", { name: "✍️ Write a quote" }))
    .toHaveAttribute("href", /closer\.hsfinest\.com\/quote\/\?prospect=ref-12&name=Dan%20Wu/);
});

test("My Pipeline: add a lead met at the door by scanning their business card", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [] }),
    "POST /v1/pipeline-read-card": () => ({ business: "deedee's Homestyle Restaurant", person: "", title: "", phone: "(408) 261-0568",
      email: "deedeerestaurant@gmail.com", website: "deedees-restaurant.com", address: "341 Lafayette St Suite 101, Santa Clara, CA 95050",
      hours: "Wed–Mon 11:30–2:45, 5:30–8:45; closed Tue", kind: "Indian restaurant" }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "＋ Add a lead" }).click();
  // A tiny JPEG stands in for the photo; the fake API "reads" it.
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
  await page.getByLabel("Photo of the business card").setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByText(/Filled in from the card/)).toBeVisible();
  await expect(page.getByLabel("Business", { exact: true })).toHaveValue("deedee's Homestyle Restaurant");
  await page.getByLabel("Note").fill("Owner in after 3");
  await page.getByRole("button", { name: "Save to pipeline" }).click();
  await expect(page.getByText("Added deedee's Homestyle Restaurant to your pipeline.")).toBeVisible();
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.path).toMatch(/^\/v1\/pipeline\/card-/);
  expect(put.body).toMatchObject({ name: "deedee's Homestyle Restaurant", category: "Indian restaurant", stage: "Contacted", phone: "(408) 261-0568",
    address: "341 Lafayette St Suite 101, Santa Clara, CA 95050", visit: "Talked to owner" });
  expect((put.body as { note: string }).note).toBe("Email: deedeerestaurant@gmail.com\nWeb: deedees-restaurant.com\nHours: Wed–Mon 11:30–2:45, 5:30–8:45; closed Tue\nOwner in after 3");
  await expect(page.locator(".card").first().getByText("🪪 Card")).toBeVisible();
});

test("Add a lead: no address on the card, so 📍 I'm here fills it from where the rep stands", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3519, longitude: -121.9469 });
  await page.route("https://nominatim.openstreetmap.org/**", (r) => r.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ address: { house_number: "341", road: "Lafayette Street", city: "Santa Clara" } }) }));
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [] }),
    "POST /v1/pipeline-read-card": () => ({ business: "deedee's Homestyle Restaurant", person: "", title: "", phone: "(408) 261-0568",
      email: "", website: "", address: "", hours: "", kind: "Restaurant" }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "＋ Add a lead" }).click();
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
  await page.getByLabel("Photo of the business card").setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByText(/no address we could read/)).toBeVisible();
  await page.getByRole("button", { name: "📍 I'm here" }).click();
  await expect(page.getByPlaceholder("Street, suite, city")).toHaveValue("341 Lafayette Street, Santa Clara");
  await page.getByPlaceholder("Street, suite, city").fill("341 Lafayette Street Suite 101, Santa Clara");
  await page.getByRole("button", { name: "Save to pipeline" }).click();
  await expect(page.getByText("Added deedee's Homestyle Restaurant to your pipeline.")).toBeVisible();
  expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({ address: "341 Lafayette Street Suite 101, Santa Clara", lat: 37.3519, lon: -121.9469 });
});

test("My Pipeline: import a vendor's lead list (any column names), skipping ones already saved", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [{ prospect_id: "node/1", name: "Fumi Kitchen LLC", category: "Restaurant", stage: "New lead", note: "",
      next_follow_up: null, outcome: "", address: "2395 Greer Rd" }] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  const csv = [
    "Company Name,Address,City,Location ZIP Code,Phone,Primary SIC Description,Executive First Name,Executive Last Name",
    "Austin Creek Consulting LLC,3639 Haven Ave Unit A242,Menlo Park,94025,Not Available,Consulting Services,Jorge,Fonseca",
    "Koris Greek Frozen Yogurt LLC,129 Wheeler Ave,Redwood City,94061,Not Available,Yogurt,George,Petroutsas",
    "Fumi Kitchen LLC,2395 Greer Rd,Palo Alto,94303,Not Available,Restaurants,,",
    "Tenzai Inc,2550 Sand Hill Rd Ste 200,Menlo Park,94025,(650) 555-0100,Nonclassified Establishments,Aner,Mazursky",
  ].join("\n");
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "📥 Import a list" }).click();
  await page.getByLabel("CSV file of leads").setInputFiles({ name: "leads.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("Read 4 businesses from leads.csv.")).toBeVisible();
  await expect(page.getByText("Skip 1 already in your pipeline")).toBeVisible();
  await page.getByRole("button", { name: "Import 3 leads" }).click();
  await expect(page.getByText(/Imported 3 leads\./)).toBeVisible();
  const puts = calls.filter((c) => c.method === "PUT");
  expect(puts).toHaveLength(3);
  expect(puts[0].body).toMatchObject({ name: "Austin Creek Consulting LLC", category: "Consulting Services", phone: null,
    address: "3639 Haven Ave Unit A242, Menlo Park 94025", note: "Contact: Jorge Fonseca", stage: "New lead" });
  expect(puts[2].body).toMatchObject({ name: "Tenzai Inc", category: "New business", phone: "(650) 555-0100" });
  expect(puts.some((p) => (p.body as { name: string }).name === "Fumi Kitchen LLC")).toBe(false);
});

test("My Pipeline: import a lead list from a photo", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [] }),
    "POST /v1/pipeline-read-list": () => ({ rows: [
      { name: "Cal Boba Group LLC", address: "108 El Camino Real", city: "San Carlos", zip: "94070", phone: "Not Available", category: "Coffee Shops", contact: "Tirtha Dong", email: "", website: "" },
      { name: "Biscotti Co", address: "1701 Rogers Ave Ste 80", city: "San Jose", zip: "95112", phone: "", category: "Nonclassified Establishments", contact: "Yun Wang", email: "", website: "" },
    ] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "📥 Import a list" }).click();
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
  await page.getByLabel("Photos of the lead list").setInputFiles({ name: "list.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(page.getByText(/Read 2 businesses\./)).toBeVisible();
  await page.getByRole("button", { name: "Import 2 leads" }).click();
  await expect(page.getByText(/Imported 2 leads\./)).toBeVisible();
  expect(calls.filter((c) => c.method === "PUT")[0].body).toMatchObject({ name: "Cal Boba Group LLC", phone: null, note: "Contact: Tirtha Dong",
    address: "108 El Camino Real, San Carlos 94070", category: "Coffee Shops" });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("My Pipeline: Import a list opens where you can see it, under a long call list", async ({ page, context }) => {
    await signIn(context, { pro: true });
    const today = new Date().toLocaleDateString("en-CA");
    const entries = Array.from({ length: 12 }, (_, i) => ({ prospect_id: `node/${i}`, name: `Shop ${i}`, category: "Retail", stage: "Contacted",
      note: "", next_follow_up: today, outcome: "" }));
    await fakeApi(page, {
      "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
      "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
      "GET /v1/pipeline": () => ({ entries }),
    });
    await page.goto(`${FIRSTKNOCK}/pipeline/`);
    const button = page.getByRole("button", { name: "📥 Import a list" });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await expect(page.getByRole("button", { name: "📄 Choose a CSV file" })).toBeInViewport();
  });
});

test("My Pipeline: after Talked to owner, a quick note (AI off: what was said is kept as the note)", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await context.addInitScript(() => { delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition; });
  const today = new Date().toLocaleDateString("en-CA");
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [{ prospect_id: "card-1", name: "Palo Alto Sol", category: "Restaurant", stage: "New lead",
      note: "met at the door", next_follow_up: null, outcome: "" }] }),
    "POST /v1/notes/tidy": () => fail(503, "Writing notes isn't turned on for this server."),
    "PUT /v1/pipeline/*": (c) => ({ prospect_id: "card-1", ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("group", { name: "Log a door visit" }).getByRole("button", { name: "Talked to owner" }).click();
  const sheet = page.getByRole("dialog", { name: "Quick note for Palo Alto Sol" });
  await expect(sheet.getByText(/keyboard's 🎤/)).toBeVisible();                              // no speech-to-text here: the keyboard's mic
  await sheet.getByRole("textbox", { name: /What happened/ }).fill("2 locations, owner Maria likes the idea");
  await sheet.getByRole("button", { name: "✨ Write it up" }).click();
  await expect(sheet.getByText("Writing notes isn't turned on yet. Fill in the boxes instead.")).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "Note", exact: true })).toHaveValue("2 locations, owner Maria likes the idea");
  await sheet.getByRole("textbox", { name: "Ask for" }).fill("Maria");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet).toHaveCount(0);
  const saved = calls.filter((c) => c.method === "PUT").at(-1)!.body as Record<string, string>;
  expect(saved.note).toBe(`${today} · Note: 2 locations, owner Maria likes the idea · Ask for: Maria\n${today} · Visit: Talked to owner\nmet at the door`);
  expect(saved.stage).toBe("Contacted");
  await page.getByRole("button", { name: "📝 Quick note" }).click();                        // a note any time
  await expect(page.getByRole("dialog", { name: "Quick note for Palo Alto Sol" })).toBeVisible();
});

test("My Pipeline: find missing addresses from the note, the map position, then the web", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await page.route("https://nominatim.openstreetmap.org/**", (r) => r.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ address: { house_number: "200", road: "Hamilton Avenue", city: "Palo Alto" } }) }));
  const entry = (id: string, name: string, o: object = {}) => ({ prospect_id: id, name, category: "Restaurant", stage: "Contacted", note: "",
    next_follow_up: null, outcome: "", city: "Palo Alto", address: "", ...o });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [
      entry("card-1", "Palo Alto Sol", { note: "met owner · 408 California Ave, Palo Alto" }),
      entry("node/2", "Classico Gelato", { lat: 37.44, lon: -122.16 }),
      entry("card-3", "Pho To Chau"),
      entry("card-4", "Done Deal", { stage: "Won" }),
    ] }),
    "POST /v1/phones/lookup": () => ({ found: { "card-3": { phone: "(650) 555-0101", address: "853 Villa St, Mountain View", source: "web" } },
      not_found: [], untried: [] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "📍 Find 3 missing addresses" }).click();
  await expect(page.getByText("Filled in 3 addresses.")).toBeVisible({ timeout: 15000 });
  const put = (id: string) => calls.filter((c) => c.method === "PUT" && c.path.endsWith(encodeURIComponent(id))).at(-1)!.body as Record<string, unknown>;
  expect(put("card-1")).toMatchObject({ address: "408 California Ave, Palo Alto" });
  expect(put("node/2").address).toContain("200 Hamilton Avenue");
  expect(put("card-3")).toMatchObject({ address: "853 Villa St, Mountain View", phone: "(650) 555-0101" });
  const ask = calls.find((c) => c.path.includes("phones/lookup"))!.body as { leads: Array<Record<string, unknown>> };
  expect(ask.leads.map((l) => l.id)).toEqual(["card-3"]);                               // only the one the free ways couldn't fill
  expect(ask.leads[0]).toMatchObject({ need_address: true });
});

test("Call ahead: find missing phones, mark each call, then route the ones worth visiting", async ({ page, context }) => {
  await signIn(context, { pro: true });
  const today = new Date().toLocaleDateString("en-CA");
  const entry = (id: string, name: string, o: object = {}) => ({ prospect_id: id, name, category: "Restaurant", stage: "Contacted", note: "keep me",
    next_follow_up: today, outcome: "", call_attempts: 0, lat: 37.42, lon: -122.14, address: `${id.length} Main St, Palo Alto`, ...o });
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes": () => ({ routes: [] }),
    "GET /v1/pipeline": () => ({ entries: [entry("node/1", "Palo Alto Sol", { phone: "(650) 328-8840" }), entry("node/2", "Classico Gelato"),
      entry("node/3", "Pho To Chau")] }),
    "POST /v1/phones/lookup": () => ({ found: { "node/2": { phone: "(650) 969-2900", source: "web", where: "classicogelato.com" } },
      not_found: ["node/3"], untried: [] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/calls/`);
  await expect(page.getByText("3 to call")).toBeVisible();
  await page.getByRole("button", { name: "🔎 Find 2 missing phones" }).click();
  await expect(page.getByText(/Found 1 number\. 1 not listed anywhere/)).toBeVisible();
  await expect(page.getByRole("link", { name: /📞 \(650\) 969-2900 · from the web/ })).toHaveAttribute("href", "tel:6509692900");
  await expect(page.getByText("No listed number: knock cold")).toBeVisible();
  const saved = calls.find((c) => c.method === "PUT" && c.path.endsWith("node%2F2"))!.body as Record<string, unknown>;
  expect(saved).toMatchObject({ phone: "(650) 969-2900", note: "keep me" });            // the number is kept on the lead, nothing else lost
  await page.getByRole("group", { name: "How the call to Palo Alto Sol went" }).getByRole("button", { name: "✅ Come by" }).click();
  const sheet = page.getByRole("dialog", { name: "Quick note for Palo Alto Sol" });         // the call went somewhere: jot it down
  await sheet.getByRole("textbox", { name: "Ask for" }).fill("Ana, manager");
  await sheet.getByRole("textbox", { name: "Best time" }).fill("after 2pm");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await expect(sheet).toHaveCount(0);
  const noted = calls.filter((c) => c.method === "PUT" && c.path.endsWith("node%2F1")).at(-1)!.body as Record<string, unknown>;
  expect(noted).toMatchObject({ note: `${today} · Ask for: Ana, manager · Best time: after 2pm\nkeep me`, outcome: "Call: come by" });
  await page.getByRole("group", { name: "How the call to Classico Gelato went" }).getByRole("button", { name: "✕ Not interested" }).click();
  const logged = calls.filter((c) => c.method === "PUT" && c.path.endsWith("node%2F1")).at(-1)!.body as Record<string, unknown>;
  expect(calls.find((c) => c.method === "PUT" && c.path.endsWith("node%2F1") && (c.body as { call_attempts?: number }).call_attempts === 1)!.body)
    .toMatchObject({ outcome: "Call: come by", call_attempts: 1, last_contacted: today, note: "keep me" });
  void logged;
  await page.getByRole("button", { name: "🧭 Route the ones to visit" }).click();
  await expect(page).toHaveURL(/\/route\/\?from=picked/);
  await expect(page.getByText("Palo Alto Sol").first()).toBeVisible();
  await expect(page.getByText("Pho To Chau").first()).toBeVisible();
  await expect(page.getByText("Classico Gelato")).toHaveCount(0);                       // said no on the phone
});

test("Call ahead: text or email ahead with your message, and see who's open now", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await page.clock.setFixedTime(new Date(2026, 11, 7, 15, 0));   // Monday 3:00 pm
  const today = "2026-12-07";
  const deedee = { prospect_id: "card-1", name: "deedee's", category: "Restaurant", stage: "Contacted", next_follow_up: today, outcome: "",
    call_attempts: 0, phone: "(408) 261-0568", address: "341 Lafayette St Suite 101, Santa Clara",
    note: "Email: deedeerestaurant@gmail.com\nHours: Wed–Mon 11:30–2:45, 5:30–8:45; closed Tue" };
  const copy = { prospect_id: "card-2", name: "Copy•Craft", category: "Print shop", stage: "Contacted", next_follow_up: today, outcome: "",
    call_attempts: 0, phone: "(408) 555-0101", address: "1 Main St, Santa Clara", note: "Owner is Sam" };
  const calls = await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/routes": () => ({ routes: [] }),
    "GET /v1/closer-profile": () => ({ profile: { rep_name: "Howie", company: "Acme Security" } }),
    "GET /v1/pipeline": () => ({ entries: [deedee, copy] }),
    "POST /v1/phones/lookup": () => ({ found: { "card-2": { phone: "", hours: "Mo-Fr 09:00-18:00", source: "map" } }, not_found: [], untried: [] }),
    "PUT /v1/pipeline/*": (c) => ({ ...(c.body as object) }),
  });
  await page.goto(`${FIRSTKNOCK}/calls/`);
  const row = page.locator(".call-list li").filter({ hasText: "deedee's" });
  await expect(row.getByText("🕒 Reopens 5:30pm")).toBeVisible();                       // between lunch and dinner
  await page.getByLabel(/When you'll be there/).fill("around 5:45");
  const text = row.getByRole("link", { name: "💬 Text" });
  const href = decodeURIComponent((await text.getAttribute("href"))!);
  expect(href).toContain("sms:4082610568?&body=Hi deedee's, this is Howie with Acme Security. I'll be near Lafayette St around 5:45");
  await expect(row.getByRole("link", { name: "✉️ Email" })).toHaveAttribute("href", /^mailto:deedeerestaurant@gmail\.com\?subject=Stopping%20by%20around%205%3A45/);
  await text.evaluate((a: HTMLAnchorElement) => a.addEventListener("click", (e) => e.preventDefault()));   // don't leave for Messages
  await text.click();
  await expect(row.getByText("✓ Texted ahead")).toBeVisible();
  expect(calls.filter((c) => c.method === "PUT" && c.path.endsWith("card-1")).at(-1)!.body).toMatchObject({ outcome: "Texted ahead", last_contacted: today });
  // Copy•Craft has a phone but no hours: the lookup finds them and keeps them on the lead.
  await page.getByRole("button", { name: "🔎 Find opening hours" }).click();
  await expect(page.locator(".call-list li").filter({ hasText: "Copy•Craft" }).getByText("🕒 Open · closes 6pm")).toBeVisible();
  expect(calls.filter((c) => c.method === "PUT" && c.path.endsWith("card-2")).at(-1)!.body).toMatchObject({ note: "Owner is Sam\nHours: Mo-Fr 09:00-18:00" });
});

test("Sign-in hiccups: a moment's 503 retries quietly; a real sign-out while loading goes to sign in and back", async ({ page, context }) => {
  await signIn(context, { pro: true });
  let pipelineCalls = 0;
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => (++pipelineCalls === 1 ? fail(503, "Couldn't check your sign-in just now. Try again in a moment.")
      : { entries: [{ prospect_id: "node/1", name: "Palo Alto Sol", category: "Restaurant", stage: "New lead", note: "", next_follow_up: null, outcome: "" }] }),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await expect(page.getByText("Palo Alto Sol").first()).toBeVisible();          // no error shown: retried
  expect(pipelineCalls).toBe(2);
});

test("Sign-in hiccups: really signed out while loading a page goes to HS Finest sign-in, then back", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await page.route("https://accounts.hsfinest.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<h1>Sign in</h1>" }));
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/payday/*": () => fail(401, "Your session expired. Sign in again."),
  });
  await page.goto(`${PAYDAY}/`);
  await expect(page).toHaveURL(/accounts\.hsfinest\.com\/login\/\?.*next=http%3A%2F%2Flocalhost%3A4402%2F/);
});

test("Sign-in hiccups: signed out while saving says so (nothing typed is thrown away)", async ({ page, context }) => {
  await signIn(context, { pro: true });
  await fakeApi(page, {
    "GET /v1/me": () => ({ plan: "pro", plan_source: "personal" }),
    "GET /v1/options": () => ({ stages: ["New lead", "Contacted", "Qualified", "Won", "Passed"] }),
    "GET /v1/pipeline": () => ({ entries: [] }),
    "PUT /v1/pipeline/*": () => fail(401, "Your session expired. Sign in again."),
  });
  await page.goto(`${FIRSTKNOCK}/pipeline/`);
  await page.getByRole("button", { name: "＋ Add a lead" }).click();
  await page.getByLabel("Business", { exact: true }).fill("Palo Alto Sol");
  await page.getByRole("button", { name: "Save to pipeline" }).click();
  await expect(page.getByText(/You've been signed out\. Copy anything you typed/)).toBeVisible();
  await expect(page.getByLabel("Business", { exact: true })).toHaveValue("Palo Alto Sol");   // still there
});
