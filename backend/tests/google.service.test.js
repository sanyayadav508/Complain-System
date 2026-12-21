import crypto from "node:crypto";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// Must be set before `google.service.js` imports the frozen env object.
process.env.GOOGLE_CLIENT_ID = "test-client-id.apps.googleusercontent.com";

const { googleConfig, verifyGoogleIdToken, clearGoogleKeyCache } = await import(
  "../services/google.service.js"
);

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});

const baseJwk = publicKey.export({ format: "jwk" });

const jwkFor = (kid) => ({ ...baseJwk, kid, use: "sig", alg: "RS256" });

const baseClaims = () => {
  const now = Math.floor(Date.now() / 1000);

  return {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: "google-subject-1",
    email: "Citizen@Example.com",
    email_verified: true,
    name: "Asha Verma",
    given_name: "Asha",
    family_name: "Verma",
    picture: "https://lh3.googleusercontent.com/a/profile-photo",
    iat: now,
    exp: now + 3600,
  };
};

const signToken = (claims, { kid = "test-key", header = {} } = {}) => {
  const encodedHeader = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid, ...header })
  ).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedPayload}`), privateKey)
    .toString("base64url");

  return `${encodedHeader}.${encodedPayload}.${signature}`;
};

const jwksFetch = (keys = [jwkFor("test-key")]) => {
  const fetchImpl = async () => ({
    ok: true,
    headers: { get: () => "public, max-age=3600" },
    json: async () => ({ keys }),
  });

  fetchImpl.calls = 0;
  const tracked = async (...args) => {
    fetchImpl.calls += 1;
    return fetchImpl(...args);
  };

  tracked.calls = () => fetchImpl.calls;
  return tracked;
};

beforeEach(() => {
  clearGoogleKeyCache();
});

test("returns the verified Google profile", async () => {
  const result = await verifyGoogleIdToken(signToken(baseClaims()), {
    fetchImpl: jwksFetch(),
  });

  assert.equal(result.sub, "google-subject-1");
  assert.equal(result.email, "citizen@example.com");
  assert.equal(result.name, "Asha Verma");
  assert.equal(result.picture, "https://lh3.googleusercontent.com/a/profile-photo");
  assert.equal(result.emailVerified, true);
});

test("reports public Google configuration", () => {
  assert.deepEqual(googleConfig(), { enabled: true, clientId: CLIENT_ID });
});

test("rejects a token for another client", async () => {
  const claims = { ...baseClaims(), aud: "someone-else.apps.googleusercontent.com" };

  await assert.rejects(
    verifyGoogleIdToken(signToken(claims), { fetchImpl: jwksFetch() }),
    /could not be verified/
  );
});

test("rejects an untrusted issuer", async () => {
  const claims = { ...baseClaims(), iss: "https://evil.example.com" };

  await assert.rejects(
    verifyGoogleIdToken(signToken(claims), { fetchImpl: jwksFetch() }),
    /could not be verified/
  );
});

test("rejects an expired token", async () => {
  const claims = { ...baseClaims(), exp: Math.floor(Date.now() / 1000) - 60 };

  await assert.rejects(
    verifyGoogleIdToken(signToken(claims), { fetchImpl: jwksFetch() }),
    /expired/
  );
});

test("rejects an unverified email address", async () => {
  const claims = { ...baseClaims(), email_verified: false };

  await assert.rejects(
    verifyGoogleIdToken(signToken(claims), { fetchImpl: jwksFetch() }),
    /not verified/
  );
});

test("rejects a tampered signature", async () => {
  const token = signToken(baseClaims());
  const [header, payload] = token.split(".");
  const tampered = `${header}.${payload}.${Buffer.from("not-a-signature").toString("base64url")}`;

  await assert.rejects(
    verifyGoogleIdToken(tampered, { fetchImpl: jwksFetch() }),
    /could not be verified/
  );
});

test("refreshes the key cache for a newly rotated signing key", async () => {
  const firstKey = jwkFor("first-key");
  const secondKey = jwkFor("second-key");
  let served = [firstKey];
  let calls = 0;

  const fetchImpl = async () => {
    calls += 1;
    return {
      ok: true,
      headers: { get: () => "max-age=3600" },
      json: async () => ({ keys: served }),
    };
  };

  const firstToken = signToken(baseClaims(), { kid: "first-key" });
  await verifyGoogleIdToken(firstToken, { fetchImpl });
  assert.equal(calls, 1);

  served = [firstKey, secondKey];
  const secondToken = signToken(baseClaims(), { kid: "second-key" });
  const result = await verifyGoogleIdToken(secondToken, { fetchImpl });

  assert.equal(result.email, "citizen@example.com");
  assert.equal(calls, 2);
});

test("fails closed when Google's key endpoint is unavailable", async () => {
  const fetchImpl = async () => ({ ok: false, status: 503 });

  await assert.rejects(
    verifyGoogleIdToken(signToken(baseClaims()), { fetchImpl }),
    /temporarily unavailable/
  );
});
