import { Router } from "express";
import * as service from "../services/public.service.js";
import { asyncHandler, sendOk } from "../utils/http.js";

/**
 * Public, unauthenticated transparency endpoints. They expose aggregated
 * numbers only; the service never serializes a citizen identity or address.
 */
const router = Router();

router.get(
  "/stats",
  asyncHandler(async (_req, res) =>
    res.set("Cache-Control", "public, max-age=60").json({
      success: true,
      data: await service.stats(),
    })
  )
);

router.get(
  "/categories",
  asyncHandler(async (_req, res) => sendOk(res, { items: service.categories() }))
);

export default router;
