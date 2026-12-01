/**
 * One-time import: copies data/cars.json and data/inquiries.json (from the old
 * file-based version of Sunski Auto) into MongoDB.
 *
 *   npm run import-json
 *
 * Safe to run more than once: records are matched by "id" and updated, not duplicated.
 */
require("dotenv").config();
const fs = require("fs/promises");
const path = require("path");
const { MongoClient } = require("mongodb");

const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || "sunski_auto";
const DATA_DIR = path.join(__dirname, "..", "data");

async function readJson(name) {
  try {
    return JSON.parse(await fs.readFile(path.join(DATA_DIR, name), "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// Turn ISO date strings back into real Date objects
const toDates = (doc) => {
  for (const k of ["createdAt", "updatedAt"]) if (typeof doc[k] === "string") doc[k] = new Date(doc[k]);
  return doc;
};

async function upsertAll(collection, docs) {
  if (!docs.length) return 0;
  const ops = docs.map((d) => ({ replaceOne: { filter: { id: d.id }, replacement: toDates({ ...d }), upsert: true } }));
  const r = await collection.bulkWrite(ops);
  return r.upsertedCount + r.modifiedCount;
}

(async () => {
  if (!MONGODB_URI) throw new Error("MONGODB_URI is not set (see .env.example)");
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  const db = client.db(MONGODB_DB);

  const cars = await readJson("cars.json");
  const inquiries = await readJson("inquiries.json");

  const carCount = await upsertAll(db.collection("cars"), cars);
  const inqCount = await upsertAll(db.collection("inquiries"), inquiries);

  // Keep the car id counter ahead of imported ids
  const maxId = cars.reduce((m, c) => Math.max(m, c.id || 0), 0);
  await db.collection("counters").updateOne({ _id: "cars" }, { $max: { seq: maxId } }, { upsert: true });

  console.log(`Imported ${carCount} cars and ${inqCount} inquiries into "${MONGODB_DB}".`);
  await client.close();
})().catch((err) => {
  console.error("Import failed:", err.message);
  process.exit(1);
});
