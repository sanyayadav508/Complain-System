import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyJwt } from "../../shared/jwt.js";
import { env } from "../config/env.js";

// Pure helpers are imported directly; the service never opens a database
// connection at module load, so these tests do not need PostgreSQL.
const {
  normalizePhone,
  maskPhone,
  render,
  placeholderKeys,
  retryDelayMs,
  resolveTemplate,
  allTemplates,
  complaintVariables,
} = await import("../services/whatsapp.service.js");

const { tokenFor } = await import("../services/tracking.service.js");

test("normalizePhone accepts Indian and international formats", () => {
  assert.deepEqual(normalizePhone("+91 98765 43210"), {
    valid: true,
    e164: "+919876543210",
    digits: "9876543210",
    reason: "",
  });
  assert.equal(normalizePhone("98765 43210").e164, "+919876543210");
  assert.equal(normalizePhone("098765 43210").e164, "+919876543210");
  assert.equal(normalizePhone("919876543210").e164, "+919876543210");
  assert.equal(normalizePhone("+1 415 555 0100").e164, "+14155550100");
});

test("normalizePhone rejects invalid Indian mobile numbers", () => {
  const short = normalizePhone("12345");
  assert.equal(short.valid, false);
  assert.match(short.reason, /valid mobile/i);

  const badPrefix = normalizePhone("1234567890");
  assert.equal(badPrefix.valid, false);
  assert.match(badPrefix.reason, /6-9/);

  assert.equal(normalizePhone("").valid, false);
});

test("maskPhone never exposes the full number", () => {
  const masked = maskPhone("+91 98765 43210");
  assert.equal(masked, "••••••3210");
  assert.equal(maskPhone("12"), "—");
});

test("render replaces known placeholders and blanks unknown ones", () => {
  assert.equal(
    render("Hi {{name}}, complaint {{code}} is {{status}} ({{missing}}).", {
      name: "Asha",
      code: "#123456",
      status: "Resolved",
    }),
    "Hi Asha, complaint #123456 is Resolved ()."
  );
  assert.equal(render("No variables", { a: 1 }), "No variables");
});

test("placeholderKeys lists unique variables in order", () => {
  assert.deepEqual(
    placeholderKeys("{{code}} {{officerName}} {{code}} {{trackingLink}}"),
    ["code", "officerName", "trackingLink"]
  );
});

test("retryDelayMs follows the documented backoff schedule", () => {
  assert.equal(retryDelayMs(1), 60_000);
  assert.equal(retryDelayMs(2), 5 * 60_000);
  assert.equal(retryDelayMs(3), 15 * 60_000);
  assert.equal(retryDelayMs(4), 60 * 60_000);
  assert.equal(retryDelayMs(5), 6 * 60 * 60_000);
  // Out-of-range values clamp instead of returning undefined.
  assert.equal(retryDelayMs(0), 60_000);
  assert.equal(retryDelayMs(99), 6 * 60 * 60_000);
});

test("resolveTemplate merges an admin override over the default", () => {
  const base = resolveTemplate("complaintSubmitted");
  assert.ok(base.body.includes("{{code}}"));

  const custom = resolveTemplate("complaintSubmitted", {
    complaintSubmitted: { body: "Custom {{code}}", name: "custom_name" },
  });
  assert.equal(custom.body, "Custom {{code}}");
  assert.equal(custom.name, "custom_name");
  assert.equal(custom.label, base.label);

  assert.equal(resolveTemplate("doesNotExist"), null);
});

test("allTemplates covers every shipped template", () => {
  const templates = allTemplates();
  assert.ok(Object.keys(templates).length >= 12);
  assert.ok(templates.complaintSubmitted);
  assert.ok(templates.phoneOtp);
  assert.ok(templates.integrationTest);
});

test("complaintVariables omits private citizen data", () => {
  const vars = complaintVariables({
    id: "complaint-123456",
    complaint_category: "garbage",
    status: "Resolved",
    ward_name: "Ward 35",
    officer_name: "Kavita Yadav",
    sla_hours: 24,
    user_name: "Asha Verma",
    user_email: "asha@example.com",
    address: "12 Private Lane",
    user_phone: "9876543210",
  });

  assert.equal(vars.code, "#123456");
  assert.equal(vars.ward, "Ward 35");
  assert.equal(vars.officerName, "Kavita Yadav");
  assert.ok(!("user_name" in vars));
  assert.ok(!("user_email" in vars));
  assert.ok(!("address" in vars));
  assert.ok(!("user_phone" in vars));
});

test("tracking token is signed, typed and bound to the complaint", async () => {
  const token = await tokenFor("complaint-abc");
  const claims = await verifyJwt(token, env.jwtSecret);

  assert.equal(claims.typ, "complaint-track");
  assert.equal(claims.cid, "complaint-abc");
  assert.ok(claims.exp - claims.iat > 80 * 24 * 60 * 60);

  await assert.rejects(() => verifyJwt(token, "wrong-secret-at-least-32-characters"));
});
