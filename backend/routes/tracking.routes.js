import { Router } from "express";
import * as service from "../services/tracking.service.js";
import { asyncHandler, sendOk } from "../utils/http.js";

/** Public, signed complaint tracking for WhatsApp links. */
const router = Router();

router.get(
  "/:token",
  asyncHandler(async (req, res) => sendOk(res, await service.resolve(req.params.token)))
);

export default router;
