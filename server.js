/**
 * Sunski Auto — Backend Server
 * ----------------------------
 * Node.js + Express + MongoDB (official driver).
 *
 * Public API
 *   GET    /api/health                 Health check (includes database status)
 *   GET    /api/cars                   List cars (filters: make, type, maxPrice, minPrice, q, sort, page, limit)
 *   GET    /api/cars/makes             List of distinct makes
 *   GET    /api/cars/:id               One car
 *   POST   /api/inquiries              Submit a test-drive / contact request
 *
 * Admin API (requires header  x-api-key: <ADMIN_API_KEY>)
 *   POST   /api/cars                   Add a car
 *   PUT    /api/cars/:id               Update a car
 *   DELETE /api/cars/:id               Delete a car
 *   GET    /api/inquiries              List inquiries
 *   PATCH  /api/inquiries/:id          Update inquiry status (new | contacted | closed)
 */

require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { MongoClient } = require("mongodb");

// ---------- Config ----------
const PORT = process.env.PORT || 3000;
const ADMIN_API_KEY = process.env.ADMIN_API_KEY || "change-me";
const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || "sunski_auto";

if (!MONGODB_URI) {
  console.error("ERROR: MONGODB_URI is not set. Add it to your .env file (see .env.example).");
  process.exit(1);
}

const BODY_TYPES = ["Sedan", "SUV", "Truck", "Coupe", "Electric"];
const FUEL_TYPES = ["Gas", "Hybrid", "Electric", "Diesel"];
const TRANSMISSIONS = ["Auto", "Manual"];
const INQUIRY_STATUSES = ["new", "contacted", "closed"];

// ---------- Seed data (inserted only when the cars collection is empty) ----------
const SEED_CARS = [
  { make: "Toyota",    model: "Camry XSE",          year: 2023, type: "Sedan",    price: 28900, miles: 12400, fuel: "Hybrid",   trans: "Auto",   color: "#d94f3d", badge: "Certified" },
  { make: "Honda",     model: "CR-V EX-L",          year: 2022, type: "SUV",      price: 31500, miles: 21800, fuel: "Gas",      trans: "Auto",   color: "#3a6ea5", badge: "Low Miles" },
  { make: "Ford",      model: "F-150 Lariat",       year: 2021, type: "Truck",    price: 42750, miles: 34200, fuel: "Gas",      trans: "Auto",   color: "#2b2f36", badge: "4x4" },
  { make: "Tesla",     model: "Model 3 Long Range", year: 2023, type: "Electric", price: 38900, miles: 9800,  fuel: "Electric", trans: "Auto",   color: "#e9edf2", badge: "New Arrival" },
  { make: "Chevrolet", model: "Camaro 2SS",         year: 2020, type: "Coupe",    price: 33400, miles: 27600, fuel: "Gas",      trans: "Manual", color: "#f2b630", badge: "V8" },
  { make: "Mazda",     model: "CX-5 Signature",     year: 2024, type: "SUV",      price: 36200, miles: 3100,  fuel: "Gas",      trans: "Auto",   color: "#8c1c2b", badge: "Like New" },
  { make: "Hyundai",   model: "Elantra SEL",        year: 2022, type: "Sedan",    price: 19800, miles: 25300, fuel: "Gas",      trans: "Auto",   color: "#6b7a8f", badge: "Great Value" },
  { make: "Ford",      model: "Mustang Mach-E",     year: 2022, type: "Electric", price: 41200, miles: 15700, fuel: "Electric", trans: "Auto",   color: "#2f8f83", badge: "AWD" },
  { make: "Toyota",    model: "Tacoma TRD",         year: 2021, type: "Truck",    price: 35900, miles: 30100, fuel: "Gas",      trans: "Auto",   color: "#c26a2f", badge: "Off-Road" },
];

// ---------- Database ----------
const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
let db, Cars, Inquiries, Counters;

// Cars keep a simple numeric "id" (1, 2, 3...) so URLs and the frontend stay readable.
// MongoDB's own _id is hidden from API responses.
const HIDE_ID = { projection: { _id: 0 } };

async function nextCarId() {
  const counter = await Counters.findOneAndUpdate(
    { _id: "cars" },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" }
  );
  return counter.seq;
}

async function connectDb() {
  await client.connect();
  db = client.db(MONGODB_DB);
  await db.command({ ping: 1 });

  Cars = db.collection("cars");
  Inquiries = db.collection("inquiries");
  Counters = db.collection("counters");

  // Indexes (safe to run every start; MongoDB skips ones that exist)
  await Promise.all([
    Cars.createIndex({ id: 1 }, { unique: true }),
    Cars.createIndex({ make: 1 }),
    Cars.createIndex({ type: 1, price: 1 }),
    Inquiries.createIndex({ id: 1 }, { unique: true }),
    Inquiries.createIndex({ status: 1, createdAt: -1 }),
  ]);

  // Seed sample cars the first time
  if ((await Cars.estimatedDocumentCount()) === 0) {
    const now = new Date();
    await Cars.insertMany(SEED_CARS.map((c, i) => ({ id: i + 1, ...c, createdAt: now, updatedAt: now })));
    console.log(`Seeded ${SEED_CARS.length} sample cars`);
  }

  // Make sure the id counter is never behind the highest existing id
  const [top] = await Cars.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  await Counters.updateOne({ _id: "cars" }, { $max: { seq: top ? top.id : 0 } }, { upsert: true });

  console.log(`Connected to MongoDB database "${MONGODB_DB}"`);
}

// ---------- Helpers ----------
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Wrap async route handlers so thrown errors reach the error middleware
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const str = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
// Escape user text before using it inside a MongoDB $regex
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parseCarId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Car not found");
  return id;
}

function requireAdmin(req, res, next) {
  const key = req.get("x-api-key") || "";
  const a = Buffer.from(key);
  const b = Buffer.from(ADMIN_API_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(new HttpError(401, "Unauthorized: missing or invalid x-api-key header"));
  }
  next();
}

/**
 * Validate a car payload.
 * partial = true for PUT updates (only provided fields are checked).
 * Only known fields are ever copied, so clients can't inject Mongo operators or extra keys.
 */
function validateCar(body, partial = false) {
  const errors = [];
  const car = {};
  const currentYear = new Date().getFullYear();

  const need = (field) => !partial || body[field] !== undefined;

  if (need("make")) {
    car.make = str(body.make, 50);
    if (!car.make) errors.push("make is required");
  }
  if (need("model")) {
    car.model = str(body.model, 80);
    if (!car.model) errors.push("model is required");
  }
  if (need("year")) {
    car.year = Number(body.year);
    if (!Number.isInteger(car.year) || car.year < 1950 || car.year > currentYear + 1)
      errors.push(`year must be an integer between 1950 and ${currentYear + 1}`);
  }
  if (need("type")) {
    car.type = str(body.type);
    if (!BODY_TYPES.includes(car.type)) errors.push(`type must be one of: ${BODY_TYPES.join(", ")}`);
  }
  if (need("price")) {
    car.price = Number(body.price);
    if (!Number.isFinite(car.price) || car.price <= 0) errors.push("price must be a positive number");
  }
  if (need("miles")) {
    car.miles = Number(body.miles);
    if (!Number.isInteger(car.miles) || car.miles < 0) errors.push("miles must be a non-negative integer");
  }
  if (need("fuel")) {
    car.fuel = str(body.fuel);
    if (!FUEL_TYPES.includes(car.fuel)) errors.push(`fuel must be one of: ${FUEL_TYPES.join(", ")}`);
  }
  if (need("trans")) {
    car.trans = str(body.trans);
    if (!TRANSMISSIONS.includes(car.trans)) errors.push(`trans must be one of: ${TRANSMISSIONS.join(", ")}`);
  }
  // Optional fields
  if (body.color !== undefined) {
    car.color = str(body.color, 20);
    if (car.color && !/^#[0-9a-fA-F]{6}$/.test(car.color)) errors.push("color must be a hex value like #ff8a3d");
  }
  if (body.badge !== undefined) car.badge = str(body.badge, 30);
  if (body.description !== undefined) car.description = str(body.description, 2000);

  if (errors.length) throw new HttpError(400, "Validation failed", errors);
  return car;
}

// ---------- App ----------
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // correct visitor IPs behind Render/Heroku/Nginx (used by the rate limiter)
app.use(express.json({ limit: "100kb" }));

// Basic security headers
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  next();
});

// Simple request log
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (req.path.startsWith("/api")) {
      console.log(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - start}ms)`);
    }
  });
  next();
});

// Very small in-memory rate limiter for the public inquiry form (5 per 10 minutes per IP)
const inquiryHits = new Map();
function inquiryRateLimit(req, res, next) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const hits = (inquiryHits.get(req.ip) || []).filter((t) => now - t < windowMs);
  if (hits.length >= 5) return next(new HttpError(429, "Too many requests. Please try again later."));
  hits.push(now);
  inquiryHits.set(req.ip, hits);
  next();
}

// ---------- Routes: health ----------
app.get("/api/health", wrap(async (req, res) => {
  let database = "ok";
  try {
    await db.command({ ping: 1 });
  } catch {
    database = "unreachable";
  }
  res.status(database === "ok" ? 200 : 503).json({ status: database === "ok" ? "ok" : "degraded", database, time: new Date().toISOString() });
}));

// ---------- Routes: cars ----------
app.get("/api/cars", wrap(async (req, res) => {
  const { make, type, q, sort } = req.query;
  const minPrice = Number(req.query.minPrice) || 0;
  const maxPrice = Number(req.query.maxPrice) || 0;
  const page = Math.max(parseInt(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 100);
  const keyword = typeof q === "string" ? q.trim().slice(0, 100) : "";

  // Build the MongoDB filter. Every value is coerced to a string or number,
  // so query params like ?make[$ne]=x can't become Mongo operators.
  const filter = {};
  if (typeof make === "string" && make) filter.make = new RegExp(`^${escapeRegex(make)}$`, "i");
  if (typeof type === "string" && type) filter.type = new RegExp(`^${escapeRegex(type)}$`, "i");
  if (minPrice || maxPrice) {
    filter.price = {};
    if (minPrice) filter.price.$gte = minPrice;
    if (maxPrice) filter.price.$lte = maxPrice;
  }
  if (keyword) {
    const rx = new RegExp(escapeRegex(keyword), "i");
    filter.$or = [{ make: rx }, { model: rx }, { fuel: rx }, { badge: rx }, { type: rx }];
    // Allow searching by year, e.g. "2022"
    if (/^\d{4}$/.test(keyword)) filter.$or.push({ year: Number(keyword) });
  }

  const sorts = {
    price_asc:  { price: 1 },
    price_desc: { price: -1 },
    year_desc:  { year: -1 },
    miles_asc:  { miles: 1 },
    newest:     { createdAt: -1 },
  };
  const sortBy = { ...(sorts[sort] || {}), id: 1 }; // id as a tiebreaker keeps paging stable

  const [data, total] = await Promise.all([
    Cars.find(filter, HIDE_ID).sort(sortBy).skip((page - 1) * limit).limit(limit).toArray(),
    Cars.countDocuments(filter),
  ]);

  res.json({ data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
}));

app.get("/api/cars/makes", wrap(async (req, res) => {
  const makes = await Cars.distinct("make");
  res.json({ data: makes.sort((a, b) => a.localeCompare(b)) });
}));

app.get("/api/cars/:id", wrap(async (req, res) => {
  const car = await Cars.findOne({ id: parseCarId(req.params.id) }, HIDE_ID);
  if (!car) throw new HttpError(404, "Car not found");
  res.json({ data: car });
}));

app.post("/api/cars", requireAdmin, wrap(async (req, res) => {
  const input = validateCar(req.body || {});
  const now = new Date();
  const car = { id: await nextCarId(), ...input, createdAt: now, updatedAt: now };
  await Cars.insertOne(car);
  delete car._id; // insertOne adds _id to the object
  res.status(201).json({ data: car });
}));

app.put("/api/cars/:id", requireAdmin, wrap(async (req, res) => {
  const id = parseCarId(req.params.id);
  const changes = validateCar(req.body || {}, true);
  const car = await Cars.findOneAndUpdate(
    { id },
    { $set: { ...changes, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!car) throw new HttpError(404, "Car not found");
  delete car._id;
  res.json({ data: car });
}));

app.delete("/api/cars/:id", requireAdmin, wrap(async (req, res) => {
  const { deletedCount } = await Cars.deleteOne({ id: parseCarId(req.params.id) });
  if (!deletedCount) throw new HttpError(404, "Car not found");
  res.status(204).end();
}));

// ---------- Routes: inquiries (test drives / contact) ----------
app.post("/api/inquiries", inquiryRateLimit, wrap(async (req, res) => {
  const body = req.body || {};

  // Honeypot field: real users never fill this in (it's hidden in the form)
  if (str(body.website)) return res.status(201).json({ data: { ok: true } });

  const errors = [];
  const inquiry = {
    name: str(body.name, 100),
    email: str(body.email, 150).toLowerCase(),
    phone: str(body.phone, 30),
    carId: body.carId ? Number(body.carId) : null,
    preferredDate: str(body.preferredDate, 10),
    message: str(body.message, 2000),
  };

  if (!inquiry.name) errors.push("name is required");
  if (!isEmail(inquiry.email)) errors.push("a valid email is required");
  if (inquiry.phone && !/^[0-9()+\-.\s]{7,30}$/.test(inquiry.phone)) errors.push("phone number looks invalid");
  if (inquiry.preferredDate && !/^\d{4}-\d{2}-\d{2}$/.test(inquiry.preferredDate)) errors.push("preferredDate must be YYYY-MM-DD");

  if (inquiry.carId !== null) {
    const car = Number.isInteger(inquiry.carId) ? await Cars.findOne({ id: inquiry.carId }) : null;
    if (!car) errors.push("selected vehicle no longer exists");
    else inquiry.carLabel = `${car.year} ${car.make} ${car.model}`;
  }
  if (errors.length) throw new HttpError(400, "Validation failed", errors);

  const record = { id: crypto.randomUUID(), ...inquiry, status: "new", createdAt: new Date() };
  await Inquiries.insertOne(record);

  console.log(`New inquiry from ${record.name} <${record.email}>${record.carLabel ? " about " + record.carLabel : ""}`);
  // TODO: send an email notification here (e.g. with nodemailer or an email API)

  res.status(201).json({ data: { id: record.id, ok: true } });
}));

app.get("/api/inquiries", requireAdmin, wrap(async (req, res) => {
  const filter = {};
  if (typeof req.query.status === "string" && req.query.status) filter.status = req.query.status;
  const data = await Inquiries.find(filter, HIDE_ID).sort({ createdAt: -1 }).limit(500).toArray();
  res.json({ data });
}));

app.patch("/api/inquiries/:id", requireAdmin, wrap(async (req, res) => {
  const status = str(req.body?.status);
  if (!INQUIRY_STATUSES.includes(status))
    throw new HttpError(400, `status must be one of: ${INQUIRY_STATUSES.join(", ")}`);
  const updated = await Inquiries.findOneAndUpdate(
    { id: String(req.params.id) },
    { $set: { status, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!updated) throw new HttpError(404, "Inquiry not found");
  delete updated._id;
  res.json({ data: updated });
}));

// ---------- Static frontend ----------
app.use(express.static(path.join(__dirname, "public")));

// Unknown API routes -> JSON 404
app.use("/api", (req, res, next) => next(new HttpError(404, "Endpoint not found")));

// Anything else -> the frontend
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// ---------- Error handler ----------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") err = new HttpError(400, "Invalid JSON body");
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? "Internal server error" : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
});

// ---------- Start / stop ----------
let server;

async function start() {
  try {
    await connectDb();
  } catch (err) {
    console.error("Could not connect to MongoDB:", err.message);
    console.error("Check MONGODB_URI in your .env file and, for MongoDB Atlas, that your IP is on the Network Access list.");
    process.exit(1);
  }
  server = app.listen(PORT, () => {
    console.log(`Sunski Auto running at http://localhost:${PORT}`);
    if (ADMIN_API_KEY === "change-me") {
      console.warn("WARNING: ADMIN_API_KEY is not set. Set it before deploying.");
    }
  });
}

async function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  if (server) await new Promise((resolve) => server.close(resolve));
  await client.close();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();
