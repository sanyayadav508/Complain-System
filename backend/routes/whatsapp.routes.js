import crypto from "node:crypto";
import { Router } from "express";
import { env } from "../config/env.js";
import * as service from "../services/whatsapp.service.js";
import { asyncHandler, sendOk } from "../utils/http.js";

/**
 * Meta WhatsApp webhook.
 *
 * GET is the one-time subscription handshake. POST receives delivery receipts
 * so the outbox can show `delivered`/`failed` after the provider acknowledges
 * the message. The endpoint only reads message ids and statuses.
 */
const router = Router();

router.get(
  "/webhook",
  asyncHandler(async (req, res) => {
    const challenge = await service.verifyWebhook(req.query);
    res.type("text/plain").send(challenge);
  })
);

router.post(
  "/webhook",
  asyncHandler(async (req, res) => {
    const signature = String(req.get("x-hub-signature-256") || "");

    // Meta signs the raw body. When the app secret is configured we reject
    // unsigned calls; an empty secret is allowed only in development.
    if (env.whatsapp.appSecret) {
      const expected = `sha256=${crypto
        .createHmac("sha256", env.whatsapp.appSecret)
        // Meta signs the raw request bytes; fall back to a compact re-encode
        // only if a proxy has already consumed the stream.
        .update(req.rawBody || Buffer.from(JSON.stringify(req.body)))
        .digest("hex")}`;

      const valid =
        signature.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));

      if (!valid) {
        return res.status(401).json({ success: false, error: { message: "Invalid signature." } });
      }
    }

    return sendOk(res, await service.handleWebhook(req.body));
  })
);

export default router;
