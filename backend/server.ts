import express from "express";
import { once } from "node:events";
import { pool } from "./db.ts";
import authRoutes from "./auth/authRoutes.ts";
import walletRoutes from "./wallet/walletRoutes.ts";
import bookingRoutes from "./booking/bookingRoutes.ts";
import wishRoutes from "./wish/wishRoutes.ts";
import cookieParser from "cookie-parser";

import profileRoutes from "./profile/profileRoutes.ts";
import skillRoutes from "./skills/skillRoutes.ts";
import categoryRoutes from "./categories/categoryRoutes.ts";
import serviceRoutes from "./services/serviceRoutes.ts";
import availabilityRoutes from "./availability/availabilityRoutes.ts";
import { createTrustRouter } from "./trust/trustRoutes.ts";

import {
  errorMiddleware,
  notFoundMiddleware,
} from "./middleware/errorMiddleware.ts";
import {
  authenticateToken,
  type AuthRequest,
} from "./middleware/authMiddleware.ts";

const app = express();

async function ready() {
  const {
    rows: [r],
  } = await pool.query(
    "select current_database() as db, current_user as usr, has_schema_privilege('tv','USAGE') as access, count(*)::int as tables from pg_catalog.pg_tables where schemaname='tv'"
  );

  if (
    r.db !== "timeverse" ||
    r.usr !== "tv_runtime" ||
    !r.access ||
    r.tables !== 29
  ) {
    throw Error("Unexpected database state");
  }

  return { database: r.db, schema: "tv", tables: r.tables };
}

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.use("/api/auth", authRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/wishes", wishRoutes);
app.use("/api", profileRoutes);
app.use("/api", skillRoutes);
app.use("/api", categoryRoutes);
app.use("/api", serviceRoutes);
app.use("/api", availabilityRoutes);
app.use("/api", createTrustRouter(pool, authenticateToken));

app.get("/api/test/protected", authenticateToken, (req, res) => {
  const authReq = req as AuthRequest;

  res.json({
    message: "You are authenticated!",
    user: authReq.user,
  });
});

app.get("/health/db", async (_req, res) => {
  try {
    res.json(await ready());
  } catch {
    res.status(503).json({ error: "Database unavailable" });
  }
});

// Keep these two last, after every route: unknown URLs, then all errors.
app.use(notFoundMiddleware);
app.use(errorMiddleware);

const test = process.argv.includes("--test");

const server = app.listen(
  test ? 0 : Number(process.env.PORT || 3100),
  "127.0.0.1"
);

await once(server, "listening");

const address = server.address();

if (!address || typeof address === "string") {
  throw Error("Local bind failed");
}

const endpoint = "http://127.0.0.1:" + address.port + "/health/db";

if (test) {
  try {
    const response = await fetch(endpoint);

    if (!response.ok) throw Error();

    console.log(await response.json());

    const result = await pool.query(
      "select has_table_privilege('tv.wallets','UPDATE') as can_write, has_table_privilege('tv.users','SELECT') as can_read"
    );

    if (result.rows[0].can_write || result.rows[0].can_read) {
      throw Error();
    }

    console.log("Runtime privilege checks passed");
  } catch {
    console.error("Database readiness or permission check failed");
    process.exitCode = 1;
  } finally {
    server.close();
    await pool.end();
  }
} else {
  console.log(endpoint);

  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => server.close(() => void pool.end()));
  }
}
