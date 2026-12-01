# Sunski Auto

Car sales website: an HTML frontend served by a Node.js + Express backend, with data stored in MongoDB.

## Setup

Requires Node.js 18 or newer and a MongoDB database (local, or free on [MongoDB Atlas](https://www.mongodb.com/atlas)).

1. Install packages:
   ```bash
   npm install
   ```
2. Create your settings file:
   ```bash
   cp .env.example .env
   ```
   (Windows: `copy .env.example .env`)
3. Open `.env` and fill in:
   - `MONGODB_URI`: your connection string
   - `ADMIN_API_KEY`: a long random password for the admin routes
4. Start:
   ```bash
   npm start
   ```
   Open http://localhost:3000.

On first start the server creates the database and indexes, and adds 9 sample cars if the `cars` collection is empty. Delete them through the API (or in Atlas/Compass) once you add your real stock.

### MongoDB Atlas checklist

- **Connection string**: Atlas → your cluster → **Connect** → **Drivers** → copy the `mongodb+srv://...` string and put your database user's password into it. If the password has special characters (`@ : / ? # %`), URL-encode them.
- **Network Access**: add your computer's IP address (and later your hosting provider's). This is the most common reason the connection fails.
- **Database user**: needs "Read and write to any database" (or to `sunski_auto`).

## Settings (`.env`)

| Variable        | Default       | Purpose |
|-----------------|---------------|---------|
| `MONGODB_URI`   | (required)    | MongoDB connection string |
| `MONGODB_DB`    | `sunski_auto` | Database name |
| `ADMIN_API_KEY` | `change-me`   | Password for adding/editing/removing cars and viewing inquiries |
| `PORT`          | `3000`        | Port the server listens on |

Never commit `.env` to Git (it's already in `.gitignore`).

## Collections

| Collection  | Contents |
|-------------|----------|
| `cars`      | Vehicles. Each has a numeric `id` (1, 2, 3...) used in URLs. |
| `inquiries` | Test-drive / contact requests from the website form. |
| `counters`  | Keeps track of the next car `id`. Don't delete it. |

## Moving data from the old file-based version

If you ran the earlier version and have `data/cars.json` / `data/inquiries.json` you want to keep:

```bash
npm run import-json
```

It's safe to run more than once; records are matched by `id`, not duplicated.

## Project layout

```
sunski-auto/
├── server.js              Backend: API routes, validation, MongoDB access
├── scripts/import-json.js One-time import from the old JSON files
├── public/index.html      Frontend
├── .env.example           Settings template (copy to .env)
└── package.json
```

## API

### Public

| Method | Endpoint            | Description |
|--------|---------------------|-------------|
| GET    | `/api/health`       | Health check (also reports whether the database is reachable) |
| GET    | `/api/cars`         | List cars. Query options: `make`, `type`, `minPrice`, `maxPrice`, `q` (keyword or year), `sort` (`price_asc`, `price_desc`, `year_desc`, `miles_asc`, `newest`), `page`, `limit` |
| GET    | `/api/cars/makes`   | List of makes in stock |
| GET    | `/api/cars/:id`     | One car |
| POST   | `/api/inquiries`    | Submit a test-drive request (limited to 5 per 10 minutes per visitor) |

### Admin (send header `x-api-key: <ADMIN_API_KEY>`)

| Method | Endpoint               | Description |
|--------|------------------------|-------------|
| POST   | `/api/cars`            | Add a car |
| PUT    | `/api/cars/:id`        | Update a car (send only the fields to change) |
| DELETE | `/api/cars/:id`        | Remove a car |
| GET    | `/api/inquiries`       | List test-drive requests (`?status=new` to filter) |
| PATCH  | `/api/inquiries/:id`   | Set status: `new`, `contacted`, `closed` |

### Examples

Add a car:

```bash
curl -X POST http://localhost:3000/api/cars \
  -H "x-api-key: your-secret-key" -H "Content-Type: application/json" \
  -d '{"make":"Kia","model":"Telluride SX","year":2024,"type":"SUV","price":44500,"miles":5200,"fuel":"Gas","trans":"Auto","badge":"Just In"}'
```

Car fields: `make`, `model`, `year`, `type` (Sedan, SUV, Truck, Coupe, Electric), `price`, `miles`,
`fuel` (Gas, Hybrid, Electric, Diesel), `trans` (Auto, Manual). Optional: `color` (hex, e.g. `#d94f3d`), `badge`, `description`.

See new test-drive requests:

```bash
curl http://localhost:3000/api/inquiries?status=new -H "x-api-key: your-secret-key"
```

## Troubleshooting

| Message | Fix |
|---------|-----|
| `MONGODB_URI is not set` | Create `.env` from `.env.example` and fill it in. |
| `Could not connect to MongoDB ... ECONNREFUSED` | Local MongoDB isn't running, or the address/port is wrong. |
| `... Server selection timed out` (Atlas) | Your IP isn't on the Atlas Network Access list. |
| `bad auth : authentication failed` | Wrong username/password in the URI, or the password needs URL-encoding. |

## Before going live

- Set a strong `ADMIN_API_KEY`.
- Add email notifications for new inquiries (see the `TODO` in `server.js`).
- Run behind HTTPS (hosts such as Render or Railway handle this).
- Add your hosting provider's IP (or the provider's recommended setting) to Atlas Network Access.
