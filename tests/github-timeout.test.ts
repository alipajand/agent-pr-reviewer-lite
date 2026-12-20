/**
 * postOrUpdateComment against a local server that stalls (#84).
 *
 * The server listens on 127.0.0.1 and the injected fetch rewrites
 * https://api.github.com to it, so the real fetch (and its AbortSignal
 * handling of headers and body) runs without leaving the machine. Each test
 * passes a short `timeoutMs`; production uses 30 s.
 */

import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { COMMENT_MARKER, postOrUpdateComment } from "../src/github.js";

const TOKEN = "ghs_testtoken_do_not_leak_0123456789";
/** Short timeout for the request a test stalls; requests before it must beat it. */
const TIMEOUT_MS = 1_000;
/** Far above TIMEOUT_MS so a loaded machine does not fail the test. */
const GUARD_MS = 8_000;
/** Far above GUARD_MS: a call that settles must not have needed it. */
const LONG_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT = { timeout: 20_000 };

type Behavior =
  | "ok" // send the response and end it
  | "stall-headers" // never send headers
  | "stall-body"; // send headers and part of the body, never end it

type Plan = {
  list?: Behavior;
  listBody?: unknown;
  write?: Behavior;
  writeStatus?: number;
};

type Recorded = {
  method: string;
  url: string;
  authorization: string | undefined;
  closed: Promise<void>;
};

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function respond(
  res: ServerResponse,
  behavior: Behavior,
  status: number,
  body: string,
): void {
  if (behavior === "stall-headers") return;
  res.writeHead(status, { "content-type": "application/json" });
  if (behavior === "stall-body") {
    res.write(body.slice(0, 1));
    return;
  }
  res.end(body);
}

/** Start a fake GitHub API and return a fetch that talks to it. */
async function startServer(plan: Plan): Promise<{
  fetchFn: typeof fetch;
  requests: Recorded[];
}> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    const closed = new Promise<void>((resolve) =>
      req.socket.once("close", () => resolve()),
    );
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      authorization: req.headers.authorization,
      closed,
    });
    req.resume();
    req.on("end", () => {
      if (req.method === "GET") {
        respond(
          res,
          plan.list ?? "ok",
          200,
          JSON.stringify(plan.listBody ?? []),
        );
      } else {
        const status = plan.writeStatus ?? (req.method === "POST" ? 201 : 200);
        respond(res, plan.write ?? "ok", status, '{"id":1,"body":"x"}');
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  const fetchFn: typeof fetch = (input, init) => {
    const url = String(input);
    if (!url.startsWith("https://api.github.com/")) {
      throw new Error(`unexpected URL ${url}`);
    }
    return fetch(
      url.replace("https://api.github.com", `http://127.0.0.1:${port}`),
      init,
    );
  };
  return { fetchFn, requests };
}

const ownComment = {
  id: 42,
  body: `${COMMENT_MARKER}\nold report`,
  user: { type: "Bot" },
};

function post(fetchFn: typeof fetch, timeoutMs = TIMEOUT_MS) {
  return postOrUpdateComment({
    token: TOKEN,
    repository: "owner/repo",
    prNumber: 5,
    body: "report",
    fetchFn,
    timeoutMs,
  });
}

/** The promise must settle well before this, or the test fails. */
async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ value?: T; error?: unknown; elapsed: number }> {
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`did not settle within ${ms} ms`)),
      ms,
    );
  });
  try {
    const value = await Promise.race([promise, guard]);
    return { value, elapsed: Date.now() - start };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("did not settle")) {
      throw error;
    }
    return { error, elapsed: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

function expectNoToken(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  const err = error as Error;
  expect(err.message).not.toContain(TOKEN);
  expect(String(err.stack)).not.toContain(TOKEN);
  expect(inspect(err, { depth: 10 })).not.toContain(TOKEN);
  expect(err.message).not.toMatch(/bearer|authorization/i);
}

describe("postOrUpdateComment — bounded requests (#84)", TEST_TIMEOUT, () => {
  it("times out when the list request never sends headers", async () => {
    const { fetchFn, requests } = await startServer({ list: "stall-headers" });
    const { error, elapsed } = await settleWithin(post(fetchFn), GUARD_MS);
    expect((error as Error).message).toBe(
      `GitHub API request timed out after ${TIMEOUT_MS} ms listing comments`,
    );
    expect(elapsed).toBeGreaterThanOrEqual(TIMEOUT_MS - 20);
    expect(requests.map((r) => r.method)).toEqual(["GET"]);
    expectNoToken(error);
  });

  it("times out when the list response body stalls after the headers", async () => {
    const { fetchFn, requests } = await startServer({ list: "stall-body" });
    const { error } = await settleWithin(post(fetchFn), GUARD_MS);
    expect((error as Error).message).toBe(
      `GitHub API request timed out after ${TIMEOUT_MS} ms listing comments`,
    );
    // No write request is sent after a failed list.
    expect(requests.map((r) => r.method)).toEqual(["GET"]);
    await requests[0].closed;
    expectNoToken(error);
  });

  it("times out when the create request never sends headers", async () => {
    const { fetchFn, requests } = await startServer({
      write: "stall-headers",
    });
    const { error } = await settleWithin(post(fetchFn), GUARD_MS);
    expect((error as Error).message).toBe(
      `GitHub API request timed out after ${TIMEOUT_MS} ms creating comment`,
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST"]);
    expectNoToken(error);
  });

  it("times out when the update request never sends headers", async () => {
    const { fetchFn, requests } = await startServer({
      listBody: [ownComment],
      write: "stall-headers",
    });
    const { error } = await settleWithin(post(fetchFn), GUARD_MS);
    expect((error as Error).message).toBe(
      `GitHub API request timed out after ${TIMEOUT_MS} ms updating comment 42`,
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "PATCH"]);
    expectNoToken(error);
  });

  it("cancels a create response body that stalls instead of waiting on it", async () => {
    const { fetchFn, requests } = await startServer({ write: "stall-body" });
    // A long timeout shows the call returns because the body is cancelled,
    // not because the timeout fired.
    const { error } = await settleWithin(
      post(fetchFn, LONG_TIMEOUT_MS),
      GUARD_MS,
    );
    expect(error).toBeUndefined();
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST"]);
    // The client closes the connection that carried the unfinished body.
    await requests[1].closed;
  });

  it("cancels an update response body that stalls instead of waiting on it", async () => {
    const { fetchFn, requests } = await startServer({
      listBody: [ownComment],
      write: "stall-body",
    });
    const { error } = await settleWithin(
      post(fetchFn, LONG_TIMEOUT_MS),
      GUARD_MS,
    );
    expect(error).toBeUndefined();
    expect(requests.map((r) => r.method)).toEqual(["GET", "PATCH"]);
    expect(requests[1].url).toBe("/repos/owner/repo/issues/comments/42");
    await requests[1].closed;
  });

  it("still lists and creates a comment on a normal server", async () => {
    const { fetchFn, requests } = await startServer({});
    const { error } = await settleWithin(
      post(fetchFn, LONG_TIMEOUT_MS),
      GUARD_MS,
    );
    expect(error).toBeUndefined();
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "/repos/owner/repo/issues/5/comments?per_page=100&page=1"],
      ["POST", "/repos/owner/repo/issues/5/comments"],
    ]);
    // The token is only ever sent in the Authorization header.
    expect(requests[0].authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("still updates an existing report on a normal server", async () => {
    const { fetchFn, requests } = await startServer({
      listBody: [ownComment],
    });
    const { error } = await settleWithin(
      post(fetchFn, LONG_TIMEOUT_MS),
      GUARD_MS,
    );
    expect(error).toBeUndefined();
    expect(requests.map((r) => r.method)).toEqual(["GET", "PATCH"]);
  });
});

describe(
  "postOrUpdateComment — errors never include the token",
  TEST_TIMEOUT,
  () => {
    it("omits the token from an HTTP error on the list request", async () => {
      const { fetchFn } = await startServer({});
      const failing: typeof fetch = async (input, init) => {
        const res = await fetchFn(input, init);
        await res.body?.cancel();
        return new Response("bad credentials", {
          status: 401,
          statusText: "Unauthorized",
        });
      };
      const { error } = await settleWithin(
        post(failing, LONG_TIMEOUT_MS),
        GUARD_MS,
      );
      expect((error as Error).message).toBe(
        "GitHub API error listing comments: 401 Unauthorized",
      );
      expectNoToken(error);
    });

    it("omits the token from an HTTP error on the create request", async () => {
      const { fetchFn } = await startServer({ writeStatus: 403 });
      const { error } = await settleWithin(
        post(fetchFn, LONG_TIMEOUT_MS),
        GUARD_MS,
      );
      expect((error as Error).message).toBe(
        "GitHub API error creating comment: 403 Forbidden",
      );
      expectNoToken(error);
    });

    it("omits the token when the connection is refused", async () => {
      const { fetchFn } = await startServer({});
      // Close the server first so the port refuses connections.
      const server = servers.pop() as Server;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const { error } = await settleWithin(
        post(fetchFn, LONG_TIMEOUT_MS),
        GUARD_MS,
      );
      expectNoToken(error);
    });
  },
);
