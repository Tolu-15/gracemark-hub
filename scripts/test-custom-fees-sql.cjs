// Run with a path to an installed @electric-sql/pglite package. Uses a disposable database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require(process.argv[2] || "@electric-sql/pglite");

async function main() {
  const db = new PGlite();
  try {
    await db.exec(`
      create table public.fee_structures (
        id integer generated always as identity primary key,
        tuition_amount numeric(10,2) not null default 0 check (tuition_amount >= 0),
        development_levy numeric(10,2) not null default 0 check (development_levy >= 0),
        exam_levy numeric(10,2) not null default 0 check (exam_levy >= 0),
        total_amount numeric(10,2) generated always as (tuition_amount + development_levy + exam_levy) stored,
        due_date date
      );
      insert into fee_structures(tuition_amount, development_levy, exam_levy) values (40000, 3000, 2000);
    `);
    const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/20261214132437_custom_fee_items.sql"), "utf8");
    await db.exec(migration);
    await db.exec(migration);
    const { rows: legacy } = await db.query("select * from fee_structures where id=1");
    assert.equal(Number(legacy[0].total_amount), 45000);
    assert.equal(legacy[0].fee_items, null);
    const items = [{ name: " Books ", amount: 12000.25 }, { name: "Bus service", amount: 4500.10 }];
    const { rows: created } = await db.query(
      "insert into fee_structures(fee_items, tuition_amount, exam_levy, due_date) values ($1, 999, 999, '2027-01-15') returning *",
      [JSON.stringify(items)]);
    const id = created[0].id;
    assert.equal(Number(created[0].total_amount), 16500.35);
    assert.equal(Number(created[0].exam_levy), 0);
    assert.equal(created[0].fee_items[0].name, "Books");
    const { rows: edited } = await db.query(
      "update fee_structures set fee_items=$1, due_date='2027-01-30' where id=$2 returning *",
      [JSON.stringify([{ name: "Books", amount: 10000 }]), id]);
    assert.equal(Number(edited[0].total_amount), 10000);
    const { rows: unchanged } = await db.query(
      "update fee_structures set tuition_amount=1 where id=$1 returning total_amount", [id]);
    assert.equal(Number(unchanged[0].total_amount), 10000);
    for (const invalid of [
      [], {}, [{ name: "", amount: 100 }], [{ name: "Books", amount: 0 }],
      [{ name: "Books", amount: -1 }], [{ name: "Books", amount: 1.001 }],
      [{ name: "Books", amount: "100" }], [{ name: "Books", amount: 100000000 }],
      [{ name: "Books", amount: 1 }, { name: " books ", amount: 2 }],
    ]) {
      await assert.rejects(db.query("insert into fee_structures(fee_items) values ($1)", [JSON.stringify(invalid)]));
    }
    console.log("Custom fee SQL passed: legacy preservation, repeat migration, exact totals, edits, deadline and invalid-input rejection.");
  } finally {
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
