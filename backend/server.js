import app from "./app.js";
import { env } from "./config/env.js";
import { closeDatabase, pool } from "./config/database.js";
import { migrate } from "./db/migrate.js";
import { seed } from "./db/seed.js";
import { logger } from "./utils/logger.js";
import { runEscalationSweep } from "./services/sla.service.js";
import { processQueue as processWhatsAppQueue } from "./services/whatsapp.service.js";

let server = null;
let slaTimer = null;
let whatsappTimer = null;
let shuttingDown = false;

const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info("Shutting down", { signal });

  if (slaTimer) clearInterval(slaTimer);
  if (whatsappTimer) clearInterval(whatsappTimer);

  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }

  await closeDatabase().catch((error) => {
    logger.warn("Database pool did not close cleanly", { error: error.message });
  });

  process.exit(0);
};

const start = async () => {
  await pool.query("SELECT 1");

  await migrate();
  await seed();

  server = app.listen(env.port, () => {
    logger.info("Nagarik Bhopal API listening", {
      url: `http://localhost:${env.port}`,
      environment: env.nodeEnv,
      database: `${env.db.host}:${env.db.port}/${env.db.database}`,
    });
  });

  server.on("error", (error) => {
    logger.error("HTTP server error", { error: error.message, code: error.code });
    process.exitCode = 1;
  });

  startSlaScheduler();
  startWhatsAppScheduler();
};

/**
 * SLA deadlines are checked once a minute. The sweep is idempotent: it refreshes
 * the stored SLA flag and only escalates the next unfinished rung, so a restart
 * or two overlapping ticks cannot double-escalate a complaint.
 */
const startSlaScheduler = () => {
  if (process.env.SLA_SCHEDULER_ENABLED === "false") return;

  const tick = () =>
    runEscalationSweep().catch((error) =>
      logger.warn("SLA escalation sweep failed", { error: error.message })
    );

  slaTimer = setInterval(tick, 60_000);
  slaTimer.unref();

  // First pass shortly after startup so an overdue backlog is handled without
  // waiting for the first full minute.
  setTimeout(tick, 5_000).unref();
};

/**
 * WhatsApp retries run every 30 seconds. The outbox is the source of truth, so
 * a restart simply picks up whatever is still queued.
 */
const startWhatsAppScheduler = () => {
  if (process.env.WHATSAPP_SCHEDULER_ENABLED === "false") return;

  const tick = () =>
    processWhatsAppQueue(20).catch((error) =>
      logger.warn("WhatsApp queue tick failed", { error: error.message })
    );

  whatsappTimer = setInterval(tick, 30_000);
  whatsappTimer.unref();

  setTimeout(tick, 8_000).unref();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start().catch(async (error) => {
  logger.error("Could not start the API", {
    error: error.message,
    code: error.code,
    hint:
      error.code === "ECONNREFUSED" || error.code === "28P01"
        ? "Check DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD, and that PostgreSQL is running."
        : undefined,
  });

  await closeDatabase().catch(() => {});
  process.exit(1);
});
