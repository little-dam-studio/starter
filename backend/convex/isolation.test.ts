/**
 * Security regression tests. These must keep passing for every new table:
 * add a matching block when you add an owned resource.
 */
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

// import.meta.glob types come from vite/client (referenced by the rate limiter's test helper).
const modules = import.meta.glob("./**/*.ts");
const ISSUER = "https://test.clerk.accounts.dev";

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const as = (sub: string) =>
    t.withIdentity({
      subject: sub,
      issuer: ISSUER,
      tokenIdentifier: `${ISSUER}|${sub}`,
      email: `${sub}@example.com`,
    });
  return { t, alice: as("user_alice"), bob: as("user_bob") };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ data: { code } });
}

describe("authentication", () => {
  test("anonymous callers are rejected everywhere", async () => {
    const { t } = setup();
    await expectCode(t.query(api.notes.list, {}), "UNAUTHENTICATED");
    await expectCode(t.query(api.users.me, {}), "UNAUTHENTICATED");
    await expectCode(t.mutation(api.users.store, {}), "UNAUTHENTICATED");
    await expectCode(t.mutation(api.notes.create, { body: "x" }), "UNAUTHENTICATED");
  });

  test("signed-in but unsynced users must call store first", async () => {
    const { alice } = setup();
    await expectCode(alice.query(api.notes.list, {}), "USER_NOT_SYNCED");
  });

  test("store is idempotent and derives identity from the token only", async () => {
    const { alice } = setup();
    const id1 = await alice.mutation(api.users.store, {});
    const id2 = await alice.mutation(api.users.store, {});
    expect(id1).toEqual(id2);
    expect(await alice.query(api.users.me, {})).toMatchObject({
      _id: id1,
      email: "user_alice@example.com",
    });
  });
});

describe("tenant isolation: notes", () => {
  test("users only ever see their own notes", async () => {
    const { alice, bob } = setup();
    await alice.mutation(api.users.store, {});
    await bob.mutation(api.users.store, {});

    await alice.mutation(api.notes.create, { body: "alice secret" });
    await bob.mutation(api.notes.create, { body: "bob secret" });

    const aliceNotes = await alice.query(api.notes.list, {});
    const bobNotes = await bob.query(api.notes.list, {});
    expect(aliceNotes.map((n) => n.body)).toEqual(["alice secret"]);
    expect(bobNotes.map((n) => n.body)).toEqual(["bob secret"]);
    // No internal fields leak to clients.
    expect(Object.keys(aliceNotes[0]).sort()).toEqual(["_creationTime", "_id", "body"]);
  });

  test("users cannot modify or delete someone else's note", async () => {
    const { alice, bob } = setup();
    await alice.mutation(api.users.store, {});
    await bob.mutation(api.users.store, {});
    const noteId = await alice.mutation(api.notes.create, { body: "mine" });

    await expectCode(bob.mutation(api.notes.update, { noteId, body: "pwned" }), "NOT_FOUND");
    await expectCode(bob.mutation(api.notes.remove, { noteId }), "NOT_FOUND");

    const [note] = await alice.query(api.notes.list, {});
    expect(note.body).toBe("mine");
  });

  test("input is validated", async () => {
    const { alice } = setup();
    await alice.mutation(api.users.store, {});
    await expectCode(alice.mutation(api.notes.create, { body: "   " }), "INVALID_INPUT");
    await expectCode(
      alice.mutation(api.notes.create, { body: "x".repeat(10_001) }),
      "INVALID_INPUT",
    );
  });
});

describe("webhook", () => {
  test("rejects unsigned requests", async () => {
    const { t } = setup();
    process.env.CLERK_WEBHOOK_SECRET = "whsec_" + btoa("test-secret-test-secret-1234");
    const res = await t.fetch("/clerk-webhook", {
      method: "POST",
      body: JSON.stringify({ type: "user.deleted", data: { id: "user_alice" } }),
    });
    expect(res.status).toBe(401);
  });
});

describe("rate limits", () => {
  test("per-feature limit blocks bursts and reports retryAfter", async () => {
    const { alice } = setup();
    await alice.mutation(api.users.store, {});
    for (let i = 0; i < 10; i++) {
      await alice.mutation(api.notes.create, { body: `note ${i}` });
    }
    await expect(alice.mutation(api.notes.create, { body: "one too many" })).rejects.toMatchObject({
      data: { code: "RATE_LIMITED", retryAfter: expect.any(Number) },
    });
  });

  test("limits are per user: one user's spam doesn't block another", async () => {
    const { alice, bob } = setup();
    await alice.mutation(api.users.store, {});
    await bob.mutation(api.users.store, {});
    for (let i = 0; i < 10; i++) {
      await alice.mutation(api.notes.create, { body: `note ${i}` });
    }
    await expectCode(alice.mutation(api.notes.create, { body: "x" }), "RATE_LIMITED");
    await expect(bob.mutation(api.notes.create, { body: "fine" })).resolves.toBeTruthy();
  });

  test("every userMutation is covered by the baseline userWrite limit", async () => {
    const { alice } = setup();
    await alice.mutation(api.users.store, {});
    const noteId = await alice.mutation(api.notes.create, { body: "x" });
    // update has no feature limit of its own; the baseline (burst 40) still applies.
    let limited = false;
    for (let i = 0; i < 60 && !limited; i++) {
      try {
        await alice.mutation(api.notes.update, { noteId, body: `v${i}` });
      } catch (e) {
        expect(e).toMatchObject({ data: { code: "RATE_LIMITED" } });
        limited = true;
      }
    }
    expect(limited).toBe(true);
  });
});
