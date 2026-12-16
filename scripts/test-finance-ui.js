// Requires playwright-core, esbuild and Chromium. Everything is bundled in memory.
// All API and auth calls are replaced before bundling. No live browser session.
const { chromium } = require("playwright-core");
const { build } = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
async function run() {
  const at = "2026-01-01T08:00:00Z";
  const data = {
    period: { session_name: "2025/2026", term_code: "term1" },
    unbilled: [
      {
        student_id: "x",
        term: "term1",
        session: "2025/2026",
        class: "JSS 2",
        reason: "No applicable fee",
      },
    ],
    students: [
      { id: "s", name: "Student", admission: "001" },
      { id: "x", name: "Missing bill", admission: "002" },
    ],
    bills: [
      {
        id: "i",
        invoice_number: "INV1",
        student_id: "s",
        issued_at: at,
        status: "paid",
        total_amount: 200,
        amount_paid: 200,
        discount_amount: 0,
        term: "term1",
        session: "2025/2026",
        class: "JSS 1",
      },
    ],
    payments: [100, 100, 50].map((amount, i) => ({
      id: String(i),
      amount,
      excess: i === 2 ? 50 : 0,
      invoice_id: "i",
      paid_at: at,
      payment_reference:
        "GMF-SCHOOL-0000000000000000000000000000000000000000" + i,
      receipt_number: "receipt" + i,
      gateway: i === 1 ? "manual" : "paystack",
      status: "success",
    })),
    checkouts: [],
    refunds: [],
    legacy: [],
    adjustments: [],
  };
  const bundle = await build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client'
import FinanceBooks from './src/components/admin/FinanceBooks'
window.fetch=async()=>Response.json(${JSON.stringify(data)})
const root=createRoot(document.getElementById('root'))
window.render=(view)=>root.render(<FinanceBooks key={view} view={view} title="Gracemark school fee accounts"/>)`,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true,
    jsx: "automatic",
    write: false,
    outdir: "out",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "fixture",
        setup(ctx) {
          ctx.onResolve({ filter: /supabase\/client$/ }, () => ({
            path: "auth",
            namespace: "mock",
          }));
          ctx.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents: "export const getAuthHeaders=async()=>({}),supabase={}",
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || "/usr/bin/chromium",
    headless: true,
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (r) => r.abort());
    await page.setContent(
      '<main style="padding:12px"><div id="root"></div></main>',
    );
    const css = await require("postcss")([require("tailwindcss")]).process(
      fs.readFileSync("src/styles/globals.css", "utf8"),
      { from: "src/styles/globals.css" },
    );
    await page.addStyleTag({ content: css.css });
    for (const f of bundle.outputFiles)
      if (f.path.endsWith(".css")) await page.addStyleTag({ content: f.text });
    for (const f of bundle.outputFiles)
      if (f.path.endsWith(".js")) await page.addScriptTag({ content: f.text });
    for (const width of [360, 768, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      for (const view of [
        "payments",
        "refunds",
        "overview",
        "invoices",
        "receipts",
        "reports",
        "outstanding",
        "reconciliation",
        "audit",
      ]) {
        await page.evaluate((v) => window.render(v), view);
        await page.waitForTimeout(100);
        await page.locator(".book-scroll").first().waitFor();
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          view + " overflow at " + width,
        );
        if (view === "overview") {
          await page.getByText("Unbilled students · 1").waitFor();
          await page.getByText("Missing bill").waitFor();
          assert.equal(
            await page.getByRole("progressbar").getAttribute("aria-valuenow"),
            "100",
          );
          await page.getByRole("button", { name: /JSS 1/ }).click();
          await page.getByText("Fully paid", { exact: true }).last().waitFor();
          await page.getByLabel("Class", { exact: true }).selectOption("JSS 2");
          await page
            .getByText("No issued bills match these filters.")
            .waitFor();
          await page
            .getByRole("button", { name: "Clear", exact: true })
            .click();
        }
        if (view === "payments") {
          await page.getByText("Details", { exact: true }).first().click();
          await page.locator("dialog").waitFor();
          assert.ok(
            await page.evaluate(
              () =>
                document.querySelector("dialog").getBoundingClientRect()
                  .right <= innerWidth,
            ),
          );
          await page.keyboard.press("Escape");
        }
        if (view === "reports" && width === 768) {
          const x = require("xlsx");
          for (const format of ["CSV", "Excel"]) {
            const event = page.waitForEvent("download");
            await page
              .getByRole("button", { name: format, exact: true })
              .click();
            const file = await event;
            const book = x.read(fs.readFileSync(await file.path()));
            const rows = x.utils.sheet_to_json(
              book.Sheets[book.SheetNames[0]],
              { header: 1 },
            );
            assert.deepEqual(rows.at(-1), ["Total", 250, 0, 250]);
          }
          await page
            .getByLabel("Report", { exact: true })
            .selectOption({ label: "Student statement" });
          await page.getByLabel("Student", { exact: true }).selectOption("s");
          await page.getByText("Opening balance").waitFor();
        }
        if (view === "refunds") {
          await page.getByText("Refund History", { exact: true }).click();
          await page.getByText("No matching records.").waitFor();
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log("Finance UI passed at 360, 768 and 1366 px");
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
