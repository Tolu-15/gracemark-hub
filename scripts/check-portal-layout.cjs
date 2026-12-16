// Local browser smoke check with synthetic identities and intercepted API traffic.
// Usage: node scripts/check-portal-layout.cjs <playwright-core module path> <local port>
const { chromium } = require(process.argv[2] || "playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
require("@next/env").loadEnvConfig(root);
const origin = "http://127.0.0.1:" + Number(process.argv[3] || 3000);
const project = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "https://kfdfplxidvgoffqrfipw.supabase.co").hostname.split(".")[0];
const student = { id: "fixture-student", name: "Fixture Student", admissionNo: "TEST", className: "JSS 1" };
const pr = { student, className: "JSS 1", session: "Fixture", term: "term1", termLabel: "First Term", milestone: "PR1",
  milestoneLabel: "Progress Report 1", classSize: 1, subjects: [], summary: { total: 0, percentage: 0, grade: "F" },
  skills: null, attendance: null, generatedAt: "2026-01-01" };
const roles = ["admin", "teacher", "student", "public"];
const targetPages = process.argv.slice(4);
const widths = [375, 768, 1024, 1440];

function pages(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
    ? pages(path.join(dir, e.name)) : e.name === "page.tsx" ? [dir] : []);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  let measured = 0;
  let redirectCount = 0;
  try {
    for (const role of roles) {
      if (targetPages.length && !targetPages.some(target => target.split("/")[1] === role)) continue;
      const card = { id: "fixture-card", serial: "TEST", status: "issued", viewsAllowed: 5, viewsUsed: 0, viewsLeft: 5 };
      let verified = 0;
      const ctx = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block" });
      const uid = "00000000-0000-4000-8000-000000000001";
      const user = { id: uid, email: "fixture@example.invalid", role: "authenticated",
        aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01" };
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const enc = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
      const session = { user, expires_at: exp, expires_in: 3600, token_type: "bearer", refresh_token: "fixture",
        access_token: [enc({ alg: "HS256", typ: "JWT" }), enc({ sub: uid, role: "authenticated", exp }), "ZmFrZQ"].join(".") };
      await ctx.addInitScript(({ key, session, role }) => {
        if (role !== "public") localStorage.setItem(key, JSON.stringify(session));
        sessionStorage.setItem("gm_tdev_intro_seen", "1");
      }, { key: "sb-" + project + "-auth-token", session, role });
      await ctx.routeWebSocket(url => url.host !== new URL(origin).host, socket => socket.close());
      await ctx.route("**/*", route => {
        const url = new URL(route.request().url());
        const json = body => route.fulfill({ json: body, headers: { "access-control-allow-origin": "*" } });
        if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
        if (url.pathname.startsWith("/rest/v1/")) {
          const table = url.pathname.split("/").pop();
          const rows = table === "users" ? [{ id: uid, auth_id: uid, display_name: "Fixture", role, status: "active" }]
            : table === "students" && role === "student" ? [{ id: student.id, user_id: uid, portal_access_status: "open" }]
            : table === "app_settings" ? [{ current_session: "Fixture", current_term: "term1" }] : [];
          return json(route.request().headers().accept?.includes("vnd.pgrst.object") ? rows[0] || null : rows);
        }
        if (url.pathname === "/auth/v1/user") return json(user);
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/api/auth/check-device") return json({ trusted: role === "admin" });
        if (url.pathname === "/api/admin/finance/books" && role === "admin") {
          const issued = "2026-01-01T12:00:00Z";
          return json({
            period: { session_name: "2025/2026", term_code: "term1" }, unbilled: [],
            students: [{ id: student.id, name: student.name, admission: student.admissionNo }],
            bills: [{ id: "bill", student_id: student.id, invoice_number: "INV-1", issued_at: issued, status: "paid",
              total_amount: 200, amount_paid: 200, discount_amount: 0, term: "term1", session: "2025/2026", class: student.className }],
            payments: [100, 100, 50].map((amount, i) => ({ id: String(i), invoice_id: "bill", paid_at: issued,
              payment_reference: "GMF-SCHOOL-" + "fixture-".repeat(6) + i, receipt_number: "REC-" + i,
              gateway: "paystack", status: "success", amount, excess: i === 2 ? 50 : 0 })),
            adjustments: [], refunds: [], legacy: [], checkouts: [],
          });
        }
        if (url.pathname === "/api/auth/sync-profile") return json({ ok: true, profile: { id: uid, auth_id: uid, role, status: "active" } });
        if (url.pathname === "/api/student/scratch-card/redeem") {
          if (route.request().postDataJSON().pin !== "ABCD-EFGH-JKMN") return json({ ok: false, error: "Wrong PIN" });
          card.status = "active";
          return json({ ok: true });
        }
        if (url.pathname === "/api/student/scratch-card/verify") {
          assert.equal(route.request().postDataJSON().reference, "FIXTURE-REF");
          return ++verified === 1 ? json({ ok: false, error: "Payment is pending" }) : json({
            ok: true, status: "received", receipt: {
              student: student.name, reference: "FIXTURE-REF", amount: 1000,
              session: "Fixture", term: "First Term", paidAt: "2026-01-01T12:00:00Z",
            },
          });
        }
        if (url.pathname === "/api/student/report") return json({ ok: true, student, session: "Fixture", term: "term1",
          sessions: ["Fixture"], reports: { PR1: pr, PR2: null, PR3: null, TR: null }, availableTerms: { term1: ["PR1"] }, tr: { published: true, card, price: 1000 } });
        if (url.pathname === "/api/terms") return json({ ok: true, terms: [], current_term: "term1", current_session: "Fixture" });
        if (url.pathname === "/api/maintenance") return json({ enabled: false });
        // Other endpoints intentionally exercise their unavailable state without any real requests.
        return route.fulfill({ status: 503, json: { error: "Fixture service unavailable" } });
      });
      const page = await ctx.newPage();
      let target = "";
      page.on("pageerror", e => failures.push([target, e.name, e.message.slice(0, 140)]));
      const base = path.join(root, "src", "app");
      for (const dir of pages(base)) {
        target = "/" + path.relative(base, dir).split(path.sep).join("/");
        if (targetPages.length && !targetPages.includes(target)) continue;
        const group = target.split("/")[1];
        if ((roles.includes(group) ? group : "public") !== role) continue;
        await page.goto(origin + target + (target.endsWith("/scratch-card-payment") ? "?reference=FIXTURE-REF" : ""), { waitUntil: "domcontentloaded" });
        if (role !== "public") {
          await page.locator("#portalSidebar").waitFor({ state: "attached", timeout: 30000 }).catch(() => {});
        }
        if (new URL(page.url()).pathname.replace(/\/$/, "") !== target.replace(/\/$/, "")) {
          redirectCount++;
          if (targetPages.length) failures.push([target, "unexpected redirect"]);
          continue;
        }
        if (role !== "public" && !await page.locator("#portalSidebar").count()) {
          failures.push([target, "role page did not mount", (await page.locator("body").innerText()).slice(0, 140)]);
          continue;
        }
        for (const width of widths) {
          await page.setViewportSize({ width, height: 900 });
          if (target.startsWith("/admin/finance/") && width < 1024) {
            const drawer=page.locator("#portalSidebar");
            await page.locator("#portalMobileHamburgerBtn").click();
            await drawer.waitFor({state:"visible"});
            await drawer.locator("nav").evaluate(el=>{el.scrollTop=el.scrollHeight});
            await page.keyboard.press("Escape");
            await drawer.waitFor({state:"hidden"});
            assert.equal(await drawer.evaluate(el=>getComputedStyle(el).display),"none");
            assert.equal(await drawer.locator("nav a:visible").count(),0);
          }
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (overflow > 1) failures.push([target, width, "document overflow", overflow]);
          measured++;
        }
        if (target === "/student/result") {
          await page.setViewportSize({ width: 375, height: 812 });
          await page.locator("#scratch-pin").fill("abcd-efgh-jkmn");
          await page.getByRole("button", { name: "Activate", exact: true }).click();
          await page.getByRole("button", { name: "View terminal result" }).waitFor();
          await page.getByRole("tab", { name: /PR 1/ }).click();
          await page.getByText("Fixture Student", { exact: false }).first().waitFor({ timeout: 5000 });
          await page.emulateMedia({ media: "print" });
          assert.ok((await page.pdf({ format: "A4" })).length > 1000);
          await page.emulateMedia({ media: "screen" });
        }
        if (target === "/student/scratch-card-payment") {
          await page.setViewportSize({ width: 375, height: 812 });
          await page.getByRole("button", { name: "Check again" }).click();
          await page.getByText(/Payment confirmed/).waitFor();
          assert.equal(verified, 2);
        }
        if (target === "/teacher/score-entry") {
          await page.setViewportSize({ width: 768, height: 900 });
          const toggle = page.locator("#portalMobileHamburgerBtn");
          await toggle.click();
          assert.equal(await toggle.getAttribute("aria-expanded"), "true");
          await page.keyboard.press("Escape");
          assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        }
      }
      await ctx.close();
    }
    console.log(JSON.stringify({ measured, redirectCount, failures }, null, 2));
    if (failures.length) process.exitCode = 1;
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
