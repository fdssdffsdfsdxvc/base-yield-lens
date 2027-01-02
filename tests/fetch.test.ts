import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  MAX_LABEL_LENGTH,
  MAX_RESPONSE_BYTES,
  MAX_SUMMARY_ROWS,
  assertPublicHttpsBaseUrl,
  capUntrustedText,
  embeddedIpv4Address,
  expandIpv6,
  fetchJson,
  fmtLabel,
  formatSummary,
  ipv4MappedAddress,
  isNonPublicHostname,
  normalizeLending,
  normalizePools,
  redactUrlCredentials,
  resolveBaseUrl,
  summarizeYields,
} from "../src/lib/fetch.js";

describe("summarizeYields", () => {
  it("builds a Base summary from mocked pool/lending JSON", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aerodrome",
              poolId: "0xabc",
              symbol: "WETH/USDC",
              tvlUsd: 1_000_000,
              aprPct: 12.5,
              asOf: "2026-09-25T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aave-v3",
              market: "USDC",
              supplyApyPct: 3.1,
              borrowApyPct: 4.2,
              asOf: "2026-09-25T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.chain).toBe("base");
    expect(summary.pools).toHaveLength(1);
    expect(summary.lending[0]?.market).toBe("USDC");
    const text = formatSummary(summary);
    expect(text).toContain("WETH/USDC");
    expect(text).toContain("aave-v3");
    expect(text).toContain("TVL=$1000000");
    expect(text).toContain("APR=12.50%");
    expect(text).toContain("supply=3.10%");
    expect(text).toContain("borrow=4.20%");
  });

  it("returns empty pools/lending when upstream fetch fails (offline CLI)", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.chain).toBe("base");
    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
    expect(summary.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(formatSummary(summary)).toContain("Pools: 0");
  });

  it("returns empty arrays when endpoints respond non-OK", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("boom", { status: 503 }),
    ) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
  });

  it("keeps lending data when only /pools fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response("unavailable", { status: 502 });
      }
      if (url.endsWith("/lending")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aave-v3",
              market: "WETH",
              supplyApyPct: 1.25,
              borrowApyPct: 2.5,
              asOf: "2026-09-26T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toEqual([]);
    expect(summary.lending).toHaveLength(1);
    expect(summary.lending[0]?.market).toBe("WETH");
    expect(formatSummary(summary)).toMatch(/Pools: 0[\s\S]*Lending: 1/);
  });

  it("keeps pools data when only /lending fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aerodrome",
              poolId: "0xdef",
              symbol: "cbETH/WETH",
              tvlUsd: 250_000,
              aprPct: 8.25,
              asOf: "2026-09-27T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response("unavailable", { status: 502 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toHaveLength(1);
    expect(summary.pools[0]?.symbol).toBe("cbETH/WETH");
    expect(summary.lending).toEqual([]);
    expect(formatSummary(summary)).toMatch(/Pools: 1[\s\S]*Lending: 0/);
  });

  it("treats non-array JSON bodies as empty (no formatSummary crash)", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(JSON.stringify({ error: "wrong shape" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/lending")) {
        return new Response(JSON.stringify("not-an-array"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
    expect(() => formatSummary(summary)).not.toThrow();
  });

  it("issues pools and lending requests concurrently", async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      started.push(String(input));
      await gate;
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const pending = summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });
    // Flush microtasks/macrotask queue: with sequential awaits the /lending
    // request would not start until /pools resolves, so both URLs must be
    // recorded here while the gate is still closed.
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toHaveLength(2);
    expect(started).toEqual(
      expect.arrayContaining([
        "https://mock.test/base-defi/pools",
        "https://mock.test/base-defi/lending",
      ]),
    );
    release();
    const summary = await pending;
    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
  });

  it("returns empty arrays when JSON body is malformed", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("{not-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
  });
});

describe("fetchJson", () => {
  it("issues a bodyless GET that asks the endpoint for JSON without ambient credentials, cache, or referrer leakage", async () => {
    let init: RequestInit | undefined;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, i?: RequestInit) => {
      init = i;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;

    await expect(fetchJson("https://mock.test/pools", fetchImpl)).resolves.toEqual([]);
    expect(init?.method).toBeUndefined();
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toEqual({ accept: "application/json" });
    expect(init?.credentials).toBe("omit");
    expect(init?.cache).toBe("no-store");
    expect(init?.referrerPolicy).toBe("no-referrer");
  });

  it("throws a clear HTTP error for non-OK responses", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("nope", { status: 404 }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/missing", fetchImpl),
    ).rejects.toThrow("HTTP 404 for https://mock.test/missing");
  });

  it("includes neutralized HTTP statusText in non-OK errors", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      statusText: "Service\r\nUnavailable\u001b[31m",
      headers: new Headers(),
      body: null,
    })) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:pw@mock.test/down", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(
      "HTTP 503 Service Unavailable [31m for https://***@mock.test/down",
    );
    expect(message).not.toContain("pw");
    expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  it("masks embedded credentials in HTTP error messages", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("nope", { status: 403 }),
    ) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/secret", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("HTTP 403 for https://***@mock.test/secret");
    expect(message).not.toContain("hunter2");
  });

  it("masks credentials when fetch itself rejects (e.g. unparseable-URL echo)", async () => {
    // undici throws TypeError("Failed to parse URL from <input>") with the raw
    // input embedded; the userinfo must not reach stderr/logs.
    const fetchImpl = vi.fn(async () => {
      throw new TypeError(
        "Failed to parse URL from https://user:hunter2@mock.test/bad url",
      );
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/bad url", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Request to https://***@mock.test/bad url failed");
    expect(message).not.toContain("hunter2");
  });

  it("keeps a Node system errno code for debuggability", async () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
      code: "ECONNREFUSED",
    });
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", { cause });
    }) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/refused", fetchImpl),
    ).rejects.toThrow("Request to https://mock.test/refused failed (ECONNREFUSED)");
  });

  it("does not echo untrusted error codes that are not Node errno identifiers", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("bad code"), {
          code: "ECONNREFUSED https://user:hunter2@mock.test/\u001b[31m",
        }),
      });
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/secret", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Request to https://***@mock.test/secret failed");
    expect(message).not.toContain("hunter2");
    expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it("reports fetch timeouts as a masked timeout failure", async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:secret@mock.test/slow", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Request to https://***@mock.test/slow failed (timeout)");
    expect(message).not.toContain("secret");
  });

  it("masks credentials when the body stream fails mid-read", async () => {
    // A stream error surfacing while the body is read (e.g. undici "terminated")
    // must not echo a URL-embedded secret either.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        controller.error(
          new TypeError(
            "terminated reading https://user:hunter2@mock.test/partial",
          ),
        );
      },
    });
    const fetchImpl = vi.fn(
      async () => new Response(stream, { status: 200 }),
    ) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/partial", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Request to https://***@mock.test/partial failed");
    expect(message).not.toContain("hunter2");
  });

  it("returns parsed JSON for OK responses", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, n: 42 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson<{ ok: boolean; n: number }>(
        "https://mock.test/ok",
        fetchImpl,
      ),
    ).resolves.toEqual({ ok: true, n: 42 });
  });

  it("accepts a UTF-8 BOM-prefixed JSON body", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("\uFEFF" + JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    await expect(fetchJson("https://mock.test/bom", fetchImpl)).resolves.toEqual({
      ok: true,
    });
  });

  it("throws a clear error when an OK response has no body (e.g. 204)", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, {
          status: 204,
        }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/empty", fetchImpl),
    ).rejects.toThrow("Empty response body from https://mock.test/empty");
  });

  it("throws a clear, credential-masked error for whitespace-only bodies", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(" \n\t  ", { status: 200 }),
    ) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/blank", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Empty response body from https://***@mock.test/blank");
    expect(message).not.toContain("hunter2");
  });

  it("treats a BOM-prefixed whitespace-only body as empty", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("\uFEFF \n\t  ", { status: 200 }),
    ) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/bom-blank", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Empty response body from https://***@mock.test/bom-blank");
    expect(message).not.toContain("hunter2");
  });

  it("throws a clear, credential-masked error when content-length is 0", async () => {
    const cancelled = { value: false };
    const fetchImpl = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("{}"));
        },
        cancel() {
          cancelled.value = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-length": "0" },
      });
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/zero", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Empty response body from https://***@mock.test/zero");
    expect(message).not.toContain("hunter2");
    expect(cancelled.value).toBe(true);
  });

  it("throws a clear, credential-masked error for malformed JSON", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{"ok": hunter2-secret-stuff', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    let message = "";
    try {
      await fetchJson("https://user:hunter2@mock.test/bad", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(
      "Invalid JSON in response from https://***@mock.test/bad",
    );
    expect(message).not.toContain("hunter2");
  });

  it("rejects a body whose declared content-length exceeds the cap", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) },
        }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/big", fetchImpl),
    ).rejects.toThrow(
      `HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes for https://mock.test/big`,
    );
  });

  it("does not trust non-numeric content-length; falls back to streamed byte counting", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("x".repeat(MAX_RESPONSE_BYTES + 1), {
          status: 200,
          headers: { "content-length": "abc" },
        }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/big", fetchImpl),
    ).rejects.toThrow(
      `HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes for https://mock.test/big`,
    );
  });

  it("cancels the unconsumed body on non-OK and oversize-by-content-length responses", async () => {
    // An unconsumed Response body keeps the underlying connection until GC;
    // fetchJson must cancel it explicitly when it never streams the body.
    const makeBody = (flags: { cancelled: boolean }) => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("payload"));
        },
        cancel() {
          flags.cancelled = true;
        },
      });
      return stream;
    };

    const nonOk = { cancelled: false };
    const fetchImpl = vi.fn(
      async () => new Response(makeBody(nonOk), { status: 503 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchJson("https://mock.test/unavailable", fetchImpl),
    ).rejects.toThrow("HTTP 503");
    expect(nonOk.cancelled).toBe(true);

    const oversized = { cancelled: false };
    const lengthFetch = vi.fn(async () =>
      new Response(makeBody(oversized), {
        status: 200,
        headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) },
      }),
    ) as unknown as typeof fetch;
    await expect(
      fetchJson("https://mock.test/big", lengthFetch),
    ).rejects.toThrow(`HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes`);
    expect(oversized.cancelled).toBe(true);
  });

  it("rejects a chunked body that exceeds the cap once read", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("x".repeat(MAX_RESPONSE_BYTES + 1), { status: 200 }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/big", fetchImpl),
    ).rejects.toThrow(`HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes`);

    // A hostile URL with credentials must not leak them in the error.
    let message = "";
    try {
      await fetchJson("https://user:bigsecret@mock.test/big", fetchImpl);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe(
      `HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes for https://***@mock.test/big`,
    );
    expect(message).not.toContain("bigsecret");
  });

  it("cancels a chunked body as soon as it exceeds the cap instead of buffering it", async () => {
    const chunk = new Uint8Array(1024).fill(120); // "x"
    const totalChunks = Math.ceil(MAX_RESPONSE_BYTES / chunk.byteLength) + 10;
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= totalChunks) {
          controller.close();
          return;
        }
        pulled++;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = vi.fn(
      async () => new Response(stream, { status: 200 }),
    ) as unknown as typeof fetch;

    await expect(
      fetchJson("https://mock.test/stream", fetchImpl),
    ).rejects.toThrow(`HTTP body exceeds ${MAX_RESPONSE_BYTES} bytes`);
    // The read stopped mid-body (and closed the stream) rather than draining
    // every chunk into memory before checking the size.
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(totalChunks);
  });

  it("summarizeYields falls back to empty arrays on oversized bodies", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("x".repeat(MAX_RESPONSE_BYTES + 1), { status: 200 }),
    ) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });
    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
  });
});

describe("formatSummary", () => {
  it("renders empty snapshot counts without pool/lending lines", () => {
    const text = formatSummary({
      chain: "base",
      pools: [],
      lending: [],
      fetchedAt: "2026-09-26T07:00:00.000Z",
    });

    expect(text).toBe(
      [
        "Base yield lens @ 2026-09-26T07:00:00.000Z",
        "Pools: 0",
        "Lending: 0",
      ].join("\n"),
    );
  });

  it("renders ? for non-finite numeric fields instead of NaN", () => {
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "aerodrome",
          poolId: "0xbad",
          symbol: "BAD/USDC",
          tvlUsd: Number.NaN,
          aprPct: Number.POSITIVE_INFINITY,
          asOf: "2026-09-27T00:00:00.000Z",
        },
      ],
      lending: [
        {
          protocol: "aave-v3",
          market: "USDC",
          supplyApyPct: Number.NaN,
          borrowApyPct: -Number.NaN,
          asOf: "2026-09-27T00:00:00.000Z",
        },
      ],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    });

    expect(text).toContain("TVL=$?");
    expect(text).toContain("APR=?%");
    expect(text).toContain("supply=?%");
    expect(text).toContain("borrow=?%");
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
  });

  it("normalizes negative-zero display to avoid misleading '-0.00'", () => {
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "aerodrome",
          poolId: "0xneg0",
          symbol: "WETH/USDC",
          tvlUsd: -0.1,
          aprPct: -0.0001,
          asOf: "2026-09-27T00:00:00.000Z",
        },
      ],
      lending: [
        {
          protocol: "aave-v3",
          market: "USDC",
          supplyApyPct: -1e-30,
          borrowApyPct: -0.004,
          asOf: "2026-09-27T00:00:00.000Z",
        },
      ],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    });

    expect(text).toContain("TVL=$0");
    expect(text).toContain("APR=0.00%");
    expect(text).toContain("supply=0.00%");
    expect(text).toContain("borrow=0.00%");
    expect(text).not.toContain("TVL=$-0");
    expect(text).not.toContain("APR=-0");
    expect(text).not.toContain("supply=-0");
    expect(text).not.toContain("borrow=-0");
  });

  it("drops null/non-object elements in caller-built summaries (no crash/junk rows)", () => {
    const text = formatSummary({
      chain: "base",
      pools: [
        null as unknown as any,
        42 as unknown as any,
        ["nested"] as unknown as any,
        {
          protocol: "aerodrome",
          poolId: "0xok",
          symbol: "WETH/USDC",
          tvlUsd: 10,
          aprPct: 1,
          asOf: "2026-09-27T00:00:00.000Z",
        },
      ],
      lending: [
        undefined as unknown as any,
        { protocol: "aave-v3", market: "USDC", supplyApyPct: 3, borrowApyPct: 4, asOf: "t" },
        null as unknown as any,
      ],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    });
    expect(text).toContain("Pools: 1");
    expect(text).toContain("Lending: 1");
    expect(text).toContain("WETH/USDC");
    expect(text).toContain("[aave-v3] USDC");
    expect(text).not.toContain("[?] ? TVL=$?");
  });

  it("tolerates missing pools/lending arrays at runtime", () => {
    const text = formatSummary({
      chain: "base",
      fetchedAt: "2026-09-27T08:00:00.000Z",
    } as unknown as import("../src/lib/fetch.js").YieldLensSummary);

    expect(text).toBe(
      [
        "Base yield lens @ 2026-09-27T08:00:00.000Z",
        "Pools: 0",
        "Lending: 0",
      ].join("\n"),
    );
  });

  it("renders an empty summary when the summary object itself is missing", () => {
    const empty = ["Base yield lens @ ?", "Pools: 0", "Lending: 0"].join("\n");
    expect(
      formatSummary(
        null as unknown as import("../src/lib/fetch.js").YieldLensSummary,
      ),
    ).toBe(empty);
    expect(
      formatSummary(
        undefined as unknown as import("../src/lib/fetch.js").YieldLensSummary,
      ),
    ).toBe(empty);
  });

  it("drops null/undefined elements in pools/lending arrays at runtime", () => {
    const text = formatSummary({
      chain: "base",
      pools: [null, undefined],
      lending: [null],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    } as unknown as import("../src/lib/fetch.js").YieldLensSummary);

    expect(text).toBe(
      [
        "Base yield lens @ 2026-09-27T08:00:00.000Z",
        "Pools: 0",
        "Lending: 0",
      ].join("\n"),
    );
  });

  it("caps rendered rows at MAX_SUMMARY_ROWS for caller-built summaries", () => {
    const pool = {
      protocol: "aerodrome",
      poolId: "0x1",
      symbol: "WETH/USDC",
      tvlUsd: 1,
      aprPct: 1,
      asOf: "",
    };
    const market = {
      protocol: "aave-v3",
      market: "USDC",
      supplyApyPct: 1,
      borrowApyPct: 2,
      asOf: "",
    };
    const text = formatSummary({
      chain: "base",
      pools: Array.from({ length: MAX_SUMMARY_ROWS + 5 }, () => pool),
      lending: Array.from({ length: MAX_SUMMARY_ROWS + 5 }, () => market),
      fetchedAt: "2026-09-27T08:00:00.000Z",
    });

    const lines = text.split("\n");
    expect(lines).toHaveLength(2 + MAX_SUMMARY_ROWS + 1 + MAX_SUMMARY_ROWS);
    expect(lines[1]).toBe(`Pools: ${MAX_SUMMARY_ROWS}`);
    expect(lines[2 + MAX_SUMMARY_ROWS]).toBe(`Lending: ${MAX_SUMMARY_ROWS}`);
  });

  it("omits asOf suffix when runtime timestamps are missing or non-string", () => {
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "aerodrome",
          poolId: "0x1",
          symbol: "WETH/USDC",
          tvlUsd: 1,
          aprPct: 1,
          asOf: null,
        },
      ],
      lending: [
        {
          protocol: "aave-v3",
          market: "USDC",
          supplyApyPct: 1,
          borrowApyPct: 2,
          asOf: 123,
        },
      ],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    } as unknown as import("../src/lib/fetch.js").YieldLensSummary);

    expect(text).toBe(
      [
        "Base yield lens @ 2026-09-27T08:00:00.000Z",
        "Pools: 1",
        "  - [aerodrome] WETH/USDC TVL=$1 APR=1.00%",
        "Lending: 1",
        "  - [aave-v3] USDC supply=1.00% borrow=2.00%",
      ].join("\n"),
    );
    expect(text).not.toContain("null");
    expect(text).not.toContain("123");
  });
});

describe("resolveBaseUrl", () => {
  it("uses DEFAULT when unset, blank, or whitespace", () => {
    const fallback = "https://api.example.invalid/base-defi";
    expect(resolveBaseUrl()).toBe(fallback);
    expect(resolveBaseUrl(undefined)).toBe(fallback);
    expect(resolveBaseUrl("")).toBe(fallback);
    expect(resolveBaseUrl("   ")).toBe(fallback);
    expect(resolveBaseUrl("\t\n")).toBe(fallback);
    expect(resolveBaseUrl("/")).toBe(fallback);
    expect(resolveBaseUrl("///")).toBe(fallback);
    expect(resolveBaseUrl(" / ")).toBe(fallback);
  });

  it("trims and strips trailing slashes", () => {
    expect(resolveBaseUrl(" https://mock.test/base-defi/ ")).toBe(
      "https://mock.test/base-defi",
    );
    expect(resolveBaseUrl("https://mock.test/base-defi///")).toBe(
      "https://mock.test/base-defi",
    );
  });

  it("canonicalizes the base URL so path normalization cannot bypass prefix joins", async () => {
    const base = "https://mock.test/base-defi/../secret";
    expect(resolveBaseUrl(base)).toBe("https://mock.test/secret");

    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await summarizeYields({ baseUrl: base, fetchImpl });
    expect(urls).toEqual([
      "https://mock.test/secret/pools",
      "https://mock.test/secret/lending",
    ]);
  });

  it("strips trailing backslashes, which WHATWG treats as slashes", async () => {
    expect(resolveBaseUrl("https://mock.test/base-defi\\")).toBe(
      "https://mock.test/base-defi",
    );
    expect(resolveBaseUrl("https://mock.test/base-defi\\\\")).toBe(
      "https://mock.test/base-defi",
    );
    expect(resolveBaseUrl("\\")).toBe("https://api.example.invalid/base-defi");

    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await summarizeYields({ baseUrl: "https://mock.test/base-defi\\", fetchImpl });
    expect(urls).toEqual([
      "https://mock.test/base-defi/pools",
      "https://mock.test/base-defi/lending",
    ]);
  });

  it("rejects non-https, credentialed, hostless, or invalid base URLs", () => {
    expect(() => resolveBaseUrl("http://mock.test/base-defi")).toThrow(
      /must be https/,
    );
    expect(() => resolveBaseUrl("ftp://mock.test/base-defi")).toThrow(
      /must be https/,
    );
    expect(() => resolveBaseUrl("not-a-url")).toThrow(/valid https URL/);
    expect(() => resolveBaseUrl("https://")).toThrow(
      /valid https URL|must include a host/,
    );
    expect(() =>
      resolveBaseUrl("https://user:secret@mock.test/base-defi"),
    ).toThrow(/must not embed credentials/);
    expect(() => resolveBaseUrl("https://127.0.0.1/base-defi")).toThrow(
      /must not target a private host/,
    );
    expect(() => resolveBaseUrl("https://localhost/base-defi")).toThrow(
      /must not target a private host/,
    );
  });

  it("routes blank baseUrl through summarizeYields without building relative URLs", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await summarizeYields({ baseUrl: "  ", fetchImpl });

    expect(urls).toEqual([
      "https://api.example.invalid/base-defi/pools",
      "https://api.example.invalid/base-defi/lending",
    ]);
  });

  it("joins paths without double slashes when custom base has trailing slashes", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await summarizeYields({ baseUrl: "https://mock.test/base-defi///", fetchImpl });

    expect(urls).toEqual([
      "https://mock.test/base-defi/pools",
      "https://mock.test/base-defi/lending",
    ]);
  });
});

describe("assertPublicHttpsBaseUrl", () => {
  it("accepts public https roots", () => {
    expect(() =>
      assertPublicHttpsBaseUrl("https://mock.test/base-defi"),
    ).not.toThrow();
  });

  it("rejects http and embedded credentials", () => {
    expect(() => assertPublicHttpsBaseUrl("http://mock.test/x")).toThrow(
      /must be https/,
    );
    expect(() =>
      assertPublicHttpsBaseUrl("https://u:p@mock.test/x"),
    ).toThrow(/must not embed credentials/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://user@mock.test/x"),
    ).toThrow(/must not embed credentials/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://:secret@mock.test/x"),
    ).toThrow(/must not embed credentials/);
  });

  it("rejects empty userinfo that the URL parser silently drops", () => {
    // parsed.username/password are "" for "@host" / ":@host", so a truthiness
    // check alone let embedded (empty) userinfo through and resolveBaseUrl
    // normalised it away instead of rejecting the credentialed URL.
    for (const u of [
      "https://@mock.test/x",
      "https://:@mock.test/x",
      "https:@mock.test/x",
      "HTTPS://@MOCK.TEST/x",
    ]) {
      expect(() => assertPublicHttpsBaseUrl(u), u).toThrow(/must not embed credentials/);
      expect(() => resolveBaseUrl(u), u).toThrow(/must not embed credentials/);
    }
    // An "@" in the path is not userinfo and stays allowed.
    expect(() => assertPublicHttpsBaseUrl("https://mock.test/base@x")).not.toThrow();
    expect(resolveBaseUrl("https://mock.test/base@x")).toBe("https://mock.test/base@x");
  });

  it("rejects localhost and private-network hosts", () => {
    expect(() =>
      assertPublicHttpsBaseUrl("https://localhost/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://127.0.0.1/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://10.0.0.5/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://192.168.1.1/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://172.16.0.2/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://[fd12::1]/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://api.localhost/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://100.64.1.2/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://[::ffff:127.0.0.1]/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://0.0.0.42/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://[::]/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://224.0.0.251/base-defi"),
    ).toThrow(/must not target a private host/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://metadata.google.internal/base-defi"),
    ).toThrow(/must not target a private host/);
  });

  it("rejects IDNA-homoglyph spellings of private hosts", () => {
    // The URL parser NFKC-normalizes fullwidth digits/letters and Unicode dot
    // variants, so these hostnames resolve to loopback and must not slip past
    // the private-host check just because they are written with lookalikes.
    for (const host of [
      "１２７.０.０.１", // fullwidth digits → 127.0.0.1
      "127。0。0。1", // ideographic full stop → 127.0.0.1
      "１２７．０．０．１", // fullwidth digits + fullwidth full stop
      "ｌｏｃａｌｈｏｓｔ", // fullwidth letters → localhost
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
      expect(() => resolveBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // A public host written with fullwidth letters stays allowed.
    expect(isNonPublicHostname("ｅｘａｍｐｌｅ.test")).toBe(false);
  });

  it("rejects query or hash on the API root (breaks /pools path join)", () => {
    expect(() =>
      assertPublicHttpsBaseUrl("https://mock.test/base-defi?x=1"),
    ).toThrow(/must not include query or hash/);
    expect(() =>
      assertPublicHttpsBaseUrl("https://mock.test/base-defi#frag"),
    ).toThrow(/must not include query or hash/);
    expect(() =>
      resolveBaseUrl("https://mock.test/base-defi?token=secret"),
    ).toThrow(/must not include query or hash/);
  });

  it("rejects raw control characters that the URL parser would strip or reinterpret", () => {
    for (const u of [
      "https://127.0.0.1\nevil/base-defi",
      "https://127.0.0.1\tevil/base-defi",
      "https://mock.test/base\u001b[31m-defi",
      "https://mock.test/base\u2028defi",
    ]) {
      expect(() => assertPublicHttpsBaseUrl(u), u).toThrow(/must not include control characters/);
      expect(() => resolveBaseUrl(u), u).toThrow(/must not include control characters/);
    }
    expect(() => resolveBaseUrl("https://mock.test/base-defi")).not.toThrow();
  });

  it("rejects backslashes (WHATWG URL normalizes them to slashes)", () => {
    for (const u of [
      "https://mock.test/base\\defi",
      "https://mock.test/base\\..\\admin",
      "https://mock.test\\base-defi",
    ]) {
      expect(() => assertPublicHttpsBaseUrl(u), u).toThrow(/must not include backslashes/);
      expect(() => resolveBaseUrl(u), u).toThrow(/must not include backslashes/);
    }
    // Trailing backslashes are stripped by resolveBaseUrl before validation.
    expect(resolveBaseUrl("https://mock.test/base-defi\\")).toBe(
      "https://mock.test/base-defi",
    );
  });

  it("rejects a bare trailing ? or # (empty query/hash still breaks path join)", () => {
    // new URL(...).search/hash are "" here, but `${base}/pools` would become
    // "https://mock.test/base-defi?/pools" (query) or "#/pools" (dropped fragment).
    for (const u of [
      "https://mock.test/base-defi?",
      "https://mock.test/base-defi#",
      "https://mock.test/base-defi?#",
      "https://mock.test/?",
    ]) {
      expect(() => assertPublicHttpsBaseUrl(u)).toThrow(/must not include query or hash/);
      expect(() => resolveBaseUrl(u)).toThrow(/must not include query or hash/);
    }
  });
});

describe("isNonPublicHostname", () => {
  it("flags loopback, RFC1918, link-local, .local, and IPv6 ULA", () => {
    expect(isNonPublicHostname("localhost")).toBe(true);
    expect(isNonPublicHostname("127.0.0.1")).toBe(true);
    expect(isNonPublicHostname("0.0.0.1")).toBe(true);
    expect(isNonPublicHostname("0.255.255.255")).toBe(true);
    expect(isNonPublicHostname("10.1.2.3")).toBe(true);
    expect(isNonPublicHostname("172.31.255.255")).toBe(true);
    expect(isNonPublicHostname("192.168.0.1")).toBe(true);
    expect(isNonPublicHostname("169.254.1.1")).toBe(true);
    expect(isNonPublicHostname("100.64.0.1")).toBe(true);
    expect(isNonPublicHostname("100.127.255.254")).toBe(true);
    expect(isNonPublicHostname("printer.local")).toBe(true);
    expect(isNonPublicHostname("api.localhost")).toBe(true);
    expect(isNonPublicHostname("metadata.google.internal")).toBe(true);
    // RFC 8375 home.arpa special-use domain (home networks; not publicly resolvable).
    expect(isNonPublicHostname("home.arpa")).toBe(true);
    expect(isNonPublicHostname("foo.home.arpa")).toBe(true);
    expect(isNonPublicHostname("HOME.ARPA.")).toBe(true);
    expect(isNonPublicHostname("[home.arpa]:8080")).toBe(true);
    expect(() => assertPublicHttpsBaseUrl("https://home.arpa/base-defi")).toThrow(
      /must not target a private host/,
    );
    expect(isNonPublicHostname("fd12::1")).toBe(true);
    expect(isNonPublicHostname("fe80::1")).toBe(true);
    // Node URL.hostname keeps brackets for IPv6 literals.
    expect(isNonPublicHostname("[fd12::1]")).toBe(true);
    expect(isNonPublicHostname("[fe80::1]")).toBe(true);
    // Deprecated IPv6 site-local (fec0::/10, RFC 3879) alongside ULA/link-local.
    expect(isNonPublicHostname("fec0::1")).toBe(true);
    expect(isNonPublicHostname("[fec0:0:0:1::]")).toBe(true);
    expect(isNonPublicHostname("feff::1")).toBe(true);
    expect(() => assertPublicHttpsBaseUrl("https://[fec0::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // fe7f:: is below fe80::/10 and stays public.
    expect(isNonPublicHostname("[fe7f::1]")).toBe(false);
    expect(isNonPublicHostname("[::1]")).toBe(true);
    expect(isNonPublicHostname("::")).toBe(true);
    expect(isNonPublicHostname("[::]")).toBe(true);
    expect(isNonPublicHostname("224.0.0.1")).toBe(true);
    expect(isNonPublicHostname("239.255.255.255")).toBe(true);
    expect(isNonPublicHostname("255.255.255.255")).toBe(true);
    expect(isNonPublicHostname("ff00::1")).toBe(true);
    expect(isNonPublicHostname("ff02::1")).toBe(true);
    expect(isNonPublicHostname("ff02::fb")).toBe(true);
    expect(isNonPublicHostname("[ff05::1:3]")).toBe(true);
  });

  it("flags non-canonical IP literal spellings passed directly (not via URL)", () => {
    // WHATWG URL canonicalizes these, but library callers may pass raw strings.
    expect(isNonPublicHostname("127.1")).toBe(true);
    expect(isNonPublicHostname("2130706433")).toBe(true);
    expect(isNonPublicHostname("0x7f.0.0.1")).toBe(true);
    expect(isNonPublicHostname("0177.0.0.1")).toBe(true);
    expect(isNonPublicHostname("10.1")).toBe(true);
    expect(isNonPublicHostname("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isNonPublicHostname("[::0001]")).toBe(true);
    expect(isNonPublicHostname("0:0:0:0:0:0:0:0")).toBe(true);
    // Still public after canonicalization; DNS names are untouched.
    expect(isNonPublicHostname("8.8")).toBe(false);
    expect(isNonPublicHostname("10.api.example.com")).toBe(false);
  });

  it("ignores NFKC-equivalent port and userinfo separators on private hosts", () => {
    // Compatibility characters fold to ASCII separators under NFKC, but the
    // URL parser rejects them rather than reading them as a port / userinfo
    // delimiter, so the host must be folded before classification.
    for (const host of [
      "127.0.0.1：8080", // fullwidth colon → ":"
      "１２７.０.０.１：８０８０", // fullwidth digits + fullwidth colon
      "localhost：80",
      "user：pass＠127.0.0.1：8080", // fullwidth ":" and "@" → userinfo
      "[fd12::1]：8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    // A public host with a fullwidth port separator stays public.
    expect(isNonPublicHostname("mock.test：8080")).toBe(false);
  });

  it("accepts host:port authorities (Host header / URL.host) and ignores the port", () => {
    // A bare hostname check must not pass "127.0.0.1:3000" off as a DNS name.
    expect(isNonPublicHostname("127.0.0.1:8080")).toBe(true);
    expect(isNonPublicHostname("10.0.0.1:443")).toBe(true);
    expect(isNonPublicHostname("169.254.169.254:80")).toBe(true);
    expect(isNonPublicHostname("0.0.0.0:80")).toBe(true);
    expect(isNonPublicHostname("[127.0.0.1]:8080")).toBe(true);
    expect(isNonPublicHostname("127.1:8080")).toBe(true);
    expect(isNonPublicHostname("localhost:3000")).toBe(true);
    expect(isNonPublicHostname("printer.local:8080")).toBe(true);
    expect(isNonPublicHostname("[fd12::1]:8080")).toBe(true);
    expect(isNonPublicHostname("[::1]:443")).toBe(true);
    expect(isNonPublicHostname("metadata.google.internal:8080")).toBe(true);
    // Public hosts with a port stay public, and a bare IPv6 hextet list is
    // never mistaken for host:port (multiple colons, or a bracketed literal).
    expect(isNonPublicHostname("example.com:8080")).toBe(false);
    expect(isNonPublicHostname("2606:4700::1111")).toBe(false);
    expect(isNonPublicHostname("[2606:4700::1111]:443")).toBe(false);
    expect(isNonPublicHostname("0:0:0:0:0:0:0:1")).toBe(true);
  });

  it("allows public hostnames", () => {
    expect(isNonPublicHostname("api.example.invalid")).toBe(false);
    expect(isNonPublicHostname("mock.test")).toBe(false);
    // Neighbouring arpa names are not the RFC 8375 home.arpa domain.
    expect(isNonPublicHostname("example.arpa")).toBe(false);
    expect(isNonPublicHostname("not-home.arpa")).toBe(false);
    expect(isNonPublicHostname("172.32.0.1")).toBe(false);
    expect(isNonPublicHostname("100.63.255.255")).toBe(false);
    expect(isNonPublicHostname("100.128.0.1")).toBe(false);
    expect(isNonPublicHostname("223.255.255.255")).toBe(false);
    // Neighbours of the IANA special-purpose blocks stay public.
    expect(isNonPublicHostname("192.0.1.1")).toBe(false);
    expect(isNonPublicHostname("192.0.3.1")).toBe(false);
    expect(isNonPublicHostname("198.17.255.255")).toBe(false);
    expect(isNonPublicHostname("198.20.0.1")).toBe(false);
    expect(isNonPublicHostname("198.51.101.1")).toBe(false);
    expect(isNonPublicHostname("203.0.114.1")).toBe(false);
    expect(isNonPublicHostname("2.4.0.1")).toBe(false);
    expect(isNonPublicHostname("25.0.0.1")).toBe(false);
  });

  it("flags bare single-label hostnames and .localdomain names (local-only, never public FQDNs)", () => {
    // No dot/TLD: these only resolve via a local hosts file (ip6-localhost /
    // ip6-loopback are stock /etc/hosts loopback aliases), mDNS/LAN DNS, or
    // DNS search domains — e.g. "printer" or a short metadata name. The
    // .localdomain pseudo-TLD is LAN-assigned the same way, and
    // localhost.localdomain is a loopback alias in stock /etc/hosts files.
    for (const host of [
      "printer",
      "metadata",
      "ip6-localhost",
      "ip6-loopback",
      "broadcasthost",
      "printer.",
      "printer:8080",
      "localhost.localdomain",
      "foo.localdomain",
      "router.localdomain:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    for (const host of ["printer", "ip6-localhost", "localhost.localdomain", "foo.localdomain"]) {
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // Dotted publics — including names that merely contain those labels — stay public.
    expect(isNonPublicHostname("printer.example.com")).toBe(false);
    expect(isNonPublicHostname("localdomain.example.com")).toBe(false);
    expect(isNonPublicHostname("localhost.localdomain.example.com")).toBe(false);
  });

  it("flags .onion and .alt special-use domains (never public DNS names)", () => {
    // .onion (RFC 7686) is only reachable via a local Tor resolver/proxy and
    // .alt (RFC 9476) names are defined by the local resolver, so neither is
    // a publicly resolvable API root — like .local/.home.arpa above.
    for (const host of [
      "example.onion",
      "duckduckgogg42ts5jcz5kpp3ax1b4n5p3xgr5r2b7k3t4u5v6w7y8z.onion",
      "foo.alt",
      "a.b.onion:8080",
      "foo.alt.",
      "[foo.onion]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    for (const host of ["example.onion", "foo.alt"]) {
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // Names merely containing those labels stay public.
    expect(isNonPublicHostname("onion.example.com")).toBe(false);
    expect(isNonPublicHostname("alt.example.com")).toBe(false);
    expect(isNonPublicHostname("example.onion.example.com")).toBe(false);
  });

  it("flags .i2p hosts (I2P pseudo-TLD, local addressbook/resolver only)", () => {
    // .i2p is the I2P counterpart of .onion: undelegated in the DNS root, so
    // names under it (including self-authenticating *.b32.i2p destinations)
    // resolve only via a local I2P addressbook/resolver, never public DNS.
    for (const host of [
      "example.i2p",
      "a.b32.i2p",
      "foo.i2p:8080",
      "EXAMPLE.I2P.",
      "[printer.i2p]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() =>
      assertPublicHttpsBaseUrl("https://example.i2p/base-defi"),
    ).toThrow(/must not target a private host/);
    // Names merely containing "i2p" stay public.
    expect(isNonPublicHostname("i2p.example.com")).toBe(false);
    expect(isNonPublicHostname("example.i2p.example.com")).toBe(false);
    expect(isNonPublicHostname("myi2p.example.com")).toBe(false);
  });

  it("flags RFC 6762 Appendix G private-use suffixes (.home/.lan/.corp/.intranet/.private)", () => {
    // None of these is delegated in the DNS root today, so names under them
    // resolve only via a LAN router/dnsmasq local zone (router ".home"
    // suffixes, OpenWrt's default ".lan" search domain, ...) — never a
    // public FQDN, like .localdomain above. (.internal, also in the RFC
    // 6762 Appendix G list, is already rejected as a reserved suffix.)
    for (const host of [
      "router.home",
      "nas.lan",
      "server.corp",
      "host.intranet",
      "db.private",
      "a.b.lan:8080",
      "ROUTER.HOME.",
      "[printer.lan]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    for (const host of ["router.home", "nas.lan"]) {
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // Labels that merely contain those words, and the delegated .homes
    // TLD, stay public.
    expect(isNonPublicHostname("printer.home.example.com")).toBe(false);
    expect(isNonPublicHostname("nas.lan.example.com")).toBe(false);
    expect(isNonPublicHostname("server.corp.example.com")).toBe(false);
    expect(isNonPublicHostname("example.homes")).toBe(false);
  });

  it("flags .mail hosts (ICANN name-collision TLD, never delegated)", () => {
    // .mail is the third string in ICANN's .corp/.home/.mail name-collision
    // trio: delegation was deferred indefinitely and the 2012-round
    // applications were stopped in 2018, so it remains undelegated in the
    // DNS root and *.mail names resolve only via a private/local zone,
    // like the RFC 6762 suffixes above.
    for (const host of [
      "example.mail",
      "mail-server.mail",
      "a.b.mail:8080",
      "EXAMPLE.MAIL.",
      "[printer.mail]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://example.mail/base-defi")).toThrow(
      /must not target a private host/,
    );
    // Labels merely containing "mail", and the delegated .email TLD, stay public.
    expect(isNonPublicHostname("mail.example.com")).toBe(false);
    expect(isNonPublicHostname("example.mail.example.com")).toBe(false);
    expect(isNonPublicHostname("example.email")).toBe(false);
  });

  it("flags metadata.goog, the GCP metadata-server shortcut host", () => {
    // Google documents "metadata.goog" alongside "metadata.google.internal"
    // (already rejected via .internal) as a metadata-server root URL; on a
    // GCE VM it resolves to the link-local 169.254.169.254. As a delegated
    // .goog name it previously slipped past every suffix/IP check.
    for (const host of [
      "metadata.goog",
      "METADATA.GOOG.",
      "metadata.goog:8080",
      "[metadata.goog]:8080",
      "user@metadata.goog",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() =>
      assertPublicHttpsBaseUrl("https://metadata.goog/computeMetadata/v1"),
    ).toThrow(/must not target a private host/);
    expect(() => resolveBaseUrl("https://metadata.goog/computeMetadata/v1")).toThrow(
      /must not target a private host/,
    );
    // Only the exact documented host is the metadata server; neighbouring
    // names stay public.
    expect(isNonPublicHostname("foo.metadata.goog")).toBe(false);
    expect(isNonPublicHostname("metadata.goog.example.com")).toBe(false);
    expect(isNonPublicHostname("metadata.example.com")).toBe(false);
  });

  it("flags locally-served special-use .arpa domains (resolver.arpa/service.arpa/ipv4only.arpa)", () => {
    // home.arpa (RFC 8375, asserted above) is only one of the special-use .arpa
    // zones: resolver.arpa (RFC 9462, discovery of the designated local DNS
    // resolver) and service.arpa (RFC 9665, DNS-SD service registration) are in
    // IANA's Locally-Served DNS Zones registry — answered locally, never
    // forwarded, and not globally unique — while ipv4only.arpa (RFC 8880)
    // answers are synthesized locally by DNS64 resolvers. None is a publicly
    // resolvable API root, so all must be rejected like home.arpa instead of
    // passing as public names.
    for (const host of [
      "resolver.arpa",
      "service.arpa",
      "ipv4only.arpa",
      "default.service.arpa",
      "host.default.service.arpa",
      "x.ipv4only.arpa:8080",
      "RESOLVER.ARPA.",
      "[service.arpa]:8080",
      "user@ipv4only.arpa",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    for (const host of ["resolver.arpa", "service.arpa", "ipv4only.arpa"]) {
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // Neighbouring .arpa names stay public (only these zones are local-only).
    expect(isNonPublicHostname("example.arpa")).toBe(false);
    expect(isNonPublicHostname("not-resolver.arpa")).toBe(false);
    expect(isNonPublicHostname("resolver.arpa.example.com")).toBe(false);
    expect(isNonPublicHostname("service.arpa.example.com")).toBe(false);
  });

  it("flags 6tisch.arpa/eap.arpa/eap-noob.arpa special-use hosts (no DNS records)", () => {
    // The remaining IANA special-use .arpa forward names are protocol
    // identifiers, not public DNS hosts: 6tisch.arpa (RFC 9031) is a CoAP
    // Uri-Host resolved by the local 6TiSCH join proxy (no A/AAAA/PTR records
    // requested), and eap.arpa (RFC 9965) is an EAP provisioning realm that
    // must not be looked up in DNS, along with its deprecated eap-noob.arpa
    // predecessor (RFC 9140). None is a publicly resolvable API root.
    for (const host of [
      "6tisch.arpa",
      "eap.arpa",
      "eap-noob.arpa",
      "noob.eap.arpa",
      "tls.eap.arpa",
      "x.6tisch.arpa:8080",
      "6TISCH.ARPA.",
      "EAP.ARPA.",
      "[eap.arpa]:8080",
      "user@6tisch.arpa",
      "user@eap-noob.arpa",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    for (const host of ["6tisch.arpa", "eap.arpa", "eap-noob.arpa"]) {
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`), host).toThrow(
        /must not target a private host/,
      );
    }
    // Neighbouring .arpa names stay public (only these zones are special-use).
    expect(isNonPublicHostname("not-6tisch.arpa")).toBe(false);
    expect(isNonPublicHostname("my-eap.arpa")).toBe(false);
    expect(isNonPublicHostname("6tisch.arpa.example.com")).toBe(false);
    expect(isNonPublicHostname("eap.arpa.example.com")).toBe(false);
  });

  it("does not mistake DNS names with numeric leading labels for private IPv4", () => {
    for (const host of [
      "10.api.example.com",
      "127.cdn.example",
      "192.168.example.org",
      "172.16.example.net",
      "240.example.net",
      "100.64.example",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(false);
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`)).not.toThrow();
    }
    // Real IPv4 literals (incl. trailing dot) are still flagged.
    expect(isNonPublicHostname("10.0.0.1.")).toBe(true);
    expect(isNonPublicHostname("127.0.0.1")).toBe(true);
  });

  it("flags malformed numeric-final hosts (attempted IPv4 literals) instead of passing them as public", () => {
    // WHATWG treats a host ending in a number as an attempted IPv4 literal,
    // never a DNS name, and `new URL()` rejects the malformed forms below
    // (octet >255, >4 parts, numeric TLD, hex overflow). The exported helper
    // canonicalizes exactly like `new URL()`, so it must fail closed on them
    // too instead of falling through to "public DNS name" — the plain-host
    // counterpart of the ::ffff:999.… malformed-octet fix above.
    for (const host of [
      "999.999.999.999",
      "256.256.256.256",
      "1.2.3.256",
      "1.2.3.9999",
      "1234.1.1.1",
      "1.2.3.4.5",
      "example.123",
      "foo.0x123",
      "0x100.1.1.1",
      "999.999.999.999:8080",
      "[999.999.999.999]:8080",
      "user@999.999.999.999",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    // Via a full URL these are rejected as invalid before the host check.
    expect(() => assertPublicHttpsBaseUrl("https://999.999.999.999/base-defi")).toThrow(
      /valid https URL/,
    );
    // Valid IPv4 literals (incl. shorthand) and DNS names whose final label
    // is not a number stay public, as do IPv6 literals with a dotted tail.
    for (const host of [
      "8.8.8.8",
      "8.8",
      "12.34.56.78",
      "1.2.3.4a",
      "foo.0xzz",
      "2001:4860::8.8.8.8",
      "[2001:4860::1.2.3.4]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(false);
    }
  });

  it("flags reserved 240/4 and IANA special-purpose non-global IPv4 blocks", () => {
    for (const ip of [
      "240.0.0.1",
      "250.1.2.3",
      "255.255.255.254",
      "192.0.0.8",
      "192.0.2.10",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.7",
      "203.0.113.9",
      "192.88.99.1",
      "192.52.193.1",
    ]) {
      expect(isNonPublicHostname(ip), ip).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://198.18.0.1/base-defi")).toThrow(
      /must not target a private host/,
    );
    expect(isNonPublicHostname("[::ffff:c612:1]")).toBe(true); // ::ffff:198.18.0.1
    expect(isNonPublicHostname("[::ffff:c058:6301]")).toBe(true); // ::ffff:192.88.99.1
    expect(isNonPublicHostname("[::ffff:c034:c101]")).toBe(true); // ::ffff:192.52.193.1
  });

  it("flags AS112 nameserver-redirection anycast ranges (IANA special-purpose)", () => {
    // RFC 7534/7535 AS112 v4 + v6 sinks are IANA special-purpose, not globally
    // reachable; IPv4-mapped IPv6 forms must be caught by the same range check.
    for (const ip of ["192.31.196.5", "192.175.48.1"]) {
      expect(isNonPublicHostname(ip), ip).toBe(true);
      expect(() => assertPublicHttpsBaseUrl(`https://${ip}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    expect(isNonPublicHostname("[::ffff:c01f:c405]")).toBe(true); // ::ffff:192.31.196.5
    // AS112-v6 2001:4:112::/48 (RFC 7534), including a port and the expanded form.
    for (const host of ["2001:4:112::1", "[2001:4:112::53]:8080", "[2001:4:112:0:0:0:0:1]"]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      // An IPv6 literal in a URL must be bracketed.
      const authority = host.startsWith("[") ? host : `[${host}]`;
      expect(() => assertPublicHttpsBaseUrl(`https://${authority}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // Neighbouring ranges stay public (only the /24s and /48 are special-purpose).
    expect(isNonPublicHostname("192.31.195.5")).toBe(false);
    expect(isNonPublicHostname("192.175.49.1")).toBe(false);
    expect(isNonPublicHostname("[2001:4:113::1]")).toBe(false);
  });

  it("flags 2620:4f:8000::/48 (Direct Delegation AS112 Service)", () => {
    // RFC 7534 assigns this second AS112 IPv6 anycast prefix alongside
    // 2001:4:112::/48; it is IANA special-purpose, not a real API destination.
    for (const host of [
      "2620:4f:8000::1",
      "[2620:4f:8000::53]:8080",
      "[2620:4f:8000:0:0:0:0:1]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      const authority = host.startsWith("[") ? host : `[${host}]`;
      expect(() => assertPublicHttpsBaseUrl(`https://${authority}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // Neighbouring /48s stay public.
    expect(isNonPublicHostname("[2620:4f:8001::1]")).toBe(false);
    expect(isNonPublicHostname("[2620:4f:7fff::1]")).toBe(false);
  });

  it("flags private IPv4-mapped IPv6 (::ffff:) hosts", () => {
    expect(ipv4MappedAddress("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(ipv4MappedAddress("[::ffff:7f00:1]")).toBe("127.0.0.1");
    expect(ipv4MappedAddress("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(ipv4MappedAddress("[::ffff:a00:1]")).toBe("10.0.0.1");
    expect(isNonPublicHostname("::ffff:127.0.0.1")).toBe(true);
    expect(isNonPublicHostname("[::ffff:7f00:1]")).toBe(true);
    expect(isNonPublicHostname("::ffff:10.1.2.3")).toBe(true);
    expect(isNonPublicHostname("[::ffff:c0a8:101]")).toBe(true); // 192.168.1.1
    expect(isNonPublicHostname("::ffff:8.8.8.8")).toBe(false);
    expect(isNonPublicHostname("[::ffff:808:808]")).toBe(false); // 8.8.8.8
  });

  it("rejects IPv4-mapped dotted octets above 255 instead of decoding them", () => {
    // "::ffff:999.0.0.1" is not an IPv4 literal; returning the bogus dotted
    // string from ipv4MappedAddress would misclassify it as a plain IPv4 host.
    for (const host of ["::ffff:999.0.0.1", "::ffff:127.0.0.256", "::ffff:256.256.256.256"]) {
      expect(ipv4MappedAddress(host), host).toBeNull();
      expect(embeddedIpv4Address(host), host).toBeNull();
      expect(isNonPublicHostname(host), host).toBe(true);
    }
  });

  it("flags private IPv4 embedded via NAT64, IPv4-compatible, or IPv4-translated IPv6", () => {
    // Node URL.hostname normalizes "::127.0.0.1" → "[::7f00:1]", etc.
    expect(new URL("https://[::127.0.0.1]/").hostname).toBe("[::7f00:1]");
    expect(embeddedIpv4Address("[::7f00:1]")).toBe("127.0.0.1");
    expect(embeddedIpv4Address("[64:ff9b::a9fe:a9fe]")).toBe("169.254.169.254");
    expect(embeddedIpv4Address("64:ff9b::10.0.0.1")).toBe("10.0.0.1");
    expect(embeddedIpv4Address("[::ffff:0:a9fe:a9fe]")).toBe("169.254.169.254");
    expect(embeddedIpv4Address("[0:0:0:0:0:ffff:7f00:1]")).toBe("127.0.0.1");
    expect(embeddedIpv4Address("[2606:4700::1111]")).toBeNull();
    expect(embeddedIpv4Address("[::1]")).toBeNull();
    expect(embeddedIpv4Address("example.com")).toBeNull();
    for (const host of [
      "[::7f00:1]",
      "[64:ff9b::a9fe:a9fe]",
      "[64:ff9b::a00:1]",
      "[::ffff:0:a9fe:a9fe]",
      "[64:ff9b:1::a00:1]",
      "[64:ff9b:1::808:808]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // Public IPv4 behind NAT64 / ordinary global IPv6 stay allowed.
    expect(isNonPublicHostname("[64:ff9b::808:808]")).toBe(false);
    expect(isNonPublicHostname("[2606:4700::1111]")).toBe(false);
  });

  it("flags private IPv4 embedded in 6to4 2002::/16 addresses", () => {
    // 6to4 2002:VVVV:WWWW::/48 encodes the IPv4 gateway in hextets 1-2; a
    // private embedded address is an SSRF bypass past the plain IPv4 checks.
    expect(embeddedIpv4Address("[2002:7f00:1::]")).toBe("127.0.0.1");
    expect(embeddedIpv4Address("[2002:c0a8:101::1]")).toBe("192.168.1.1");
    expect(embeddedIpv4Address("[2002:a9fe:a9fe::]")).toBe("169.254.169.254");
    for (const host of ["[2002:7f00:1::]", "[2002:c0a8:101::1]", "[2002:a00:1::]"]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // Public IPv4 embedded in 6to4 stays allowed.
    expect(embeddedIpv4Address("[2002:808:808::1]")).toBe("8.8.8.8");
    expect(isNonPublicHostname("[2002:808:808::1]")).toBe(false);
  });

  it("flags private IPv4 embedded in Teredo 2001::/32 addresses", () => {
    // Teredo 2001:0000:SSSS:CCCC::/48 (RFC 4380) encodes the Teredo server's
    // IPv4 in hextets 2-3; a private embedded address is an SSRF bypass past
    // the plain IPv4 checks, just like the 6to4 gateway above.
    expect(embeddedIpv4Address("[2001:0:7f00:1::]")).toBe("127.0.0.1");
    expect(embeddedIpv4Address("[2001:0:c0a8:101::]")).toBe("192.168.1.1");
    expect(embeddedIpv4Address("[2001:0:a9fe:a9fe::]")).toBe("169.254.169.254");
    for (const host of [
      "[2001:0:7f00:1::]",
      "[2001:0:c0a8:101::]",
      "[2001:0:a9fe:a9fe::]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      expect(() => assertPublicHttpsBaseUrl(`https://${host}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // A public Teredo server address (8.8.8.8) stays allowed, and a 2001:db8::/32
    // address (hextet 1 ≠ 0) is not the Teredo /32 prefix at all — it is flagged
    // separately below as a documentation prefix, not as an embedded IPv4.
    expect(embeddedIpv4Address("[2001:0:808:808::]")).toBe("8.8.8.8");
    expect(isNonPublicHostname("[2001:0:808:808::]")).toBe(false);
    expect(embeddedIpv4Address("[2001:db8::1]")).toBeNull();
    expect(isNonPublicHostname("[2001:db8::1]")).toBe(true);
  });

  it("flags IPv6 documentation prefixes 2001:db8::/32 and 3fff::/20", () => {
    // IANA special-purpose, not globally reachable (RFC 3849 / RFC 9637) — the
    // IPv6 counterpart of the TEST-NET blocks already rejected for IPv4.
    for (const host of [
      "[2001:db8::1]",
      "2001:0db8:0000::1",
      "[2001:db8:1:2::3]",
      "[2001:db8::1]:8080",
      "[3fff::1]",
      "[3fff:fff:ffff::1]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://[2001:db8::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // Neighbours of both /20s stay public.
    expect(isNonPublicHostname("[2001:db7::1]")).toBe(false);
    expect(isNonPublicHostname("[2001:db9::1]")).toBe(false);
    expect(isNonPublicHostname("[3ffe::1]")).toBe(false);
    expect(isNonPublicHostname("[3fff:1000::1]")).toBe(false);
    expect(isNonPublicHostname("[4000::1]")).toBe(false);
  });

  it("flags IPv6 discard-only 100::/64, dummy 100:0:0:1::/64, and benchmarking 2001:2::/48 addresses", () => {
    // All are IANA special-purpose and not globally reachable (RFC 6666 /
    // RFC 9780 / RFC 5180), like the IPv4 TEST-NET blocks already rejected above.
    for (const host of [
      "[100::1]",
      "100:0:0:0:1::",
      "[100::1]:8080",
      "[100:0:0:1::]",
      "100:0:0:1::1",
      "[100:0:0:1::]:8080",
      "[2001:2::1]",
      "2001:0002:0000::1",
      "[2001:2:0:1::]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://[100::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    expect(() => assertPublicHttpsBaseUrl("https://[100:0:0:1::]/base-defi")).toThrow(
      /must not target a private host/,
    );
    expect(() => assertPublicHttpsBaseUrl("https://[2001:2::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // Neighbours of the prefixes stay public. 2001:1::/32 is special-purpose
    // too (covered separately below), so only 2001:2:1:: remains public here.
    expect(isNonPublicHostname("[100:0:1::]")).toBe(false);
    expect(isNonPublicHostname("[2001:2:1::]")).toBe(false);
  });

  it("flags IETF protocol-assignment anycast 2001:1::/32 addresses", () => {
    // 2001:1::1 is the PCP anycast (RFC 7723) and 2001:1::2 the TURN anycast
    // (RFC 8155); the whole 2001:1::/32 block is IANA special-purpose inside
    // 2001::/23, so no address in it is a reachable API endpoint.
    for (const host of [
      "[2001:1::1]",
      "2001:1::2",
      "[2001:1::]:8080",
      "2001:0001:0:0:0:0:0:1234",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
      const authority = host.startsWith("[") ? host : `[${host}]`;
      expect(() => assertPublicHttpsBaseUrl(`https://${authority}/base-defi`)).toThrow(
        /must not target a private host/,
      );
    }
    // Neighbouring /32s stay public (2001:2::/48 is flagged separately above).
    expect(isNonPublicHostname("[2001:4::1]")).toBe(false);
    expect(isNonPublicHostname("[2001:5::1]")).toBe(false);
  });

  it("flags IPv6 Automatic Multicast Tunneling 2001:3::/32 addresses", () => {
    // AMT (RFC 7450) is an IETF protocol assignment inside 2001::/23, IANA
    // special-purpose and not globally reachable — like the benchmarking
    // 2001:2::/48 block rejected above.
    for (const host of [
      "[2001:3::1]",
      "2001:0003:0000::1",
      "[2001:3::]:8080",
      "[2001:3:0:1::]",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://[2001:3::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // Neighbours of the /32 stay public: a fully different 2001 hextet is not
    // within 2001:3::/32 at all (2001:2::/48 itself is flagged separately).
    expect(isNonPublicHostname("[2001:2::1]")).toBe(true);
    expect(isNonPublicHostname("[2001:4::1]")).toBe(false);
  });

  it("flags IPv6 Drone Remote ID Protocol Entity Tags 2001:30::/28 addresses", () => {
    // DRIP Entity Tags (RFC 9374) are IANA special-purpose and not globally
    // reachable.
    for (const host of [
      "[2001:30::1]",
      "2001:0030:0000::1",
      "[2001:3f::1]",
      "[2001:30::]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://[2001:30::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // Neighbours of the /28 stay public (2001:20::/28 below is ORCHIDv2).
    expect(isNonPublicHostname("[2001:0f::1]")).toBe(false);
    expect(isNonPublicHostname("[2001:40::1]")).toBe(false);
  });

  it("flags IPv6 ORCHID and SRv6 special-purpose prefixes", () => {
    for (const host of [
      "[2001:10::1]",
      "[2001:1f::1]",
      "[2001:20::1]",
      "[2001:2f::1]",
      "[5f00::1]",
      "5f00:0000:0000::1",
      "[5f00:1:2::3]:8080",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(isNonPublicHostname("[2001:f::1]")).toBe(false);
    expect(isNonPublicHostname("[2001:40::1]")).toBe(false);
    expect(isNonPublicHostname("[5eff:ffff::1]")).toBe(false);
    expect(isNonPublicHostname("[6000::1]")).toBe(false);
  });

  it("flags IPv6 multicast ff00::/8 hosts like IPv4 multicast", () => {
    for (const host of ["ff02::1", "[ff05::1:3]", "FF0E::101", "[ff02:0:0:0:0:0:0:1]"]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(() => assertPublicHttpsBaseUrl("https://[ff02::1]/base-defi")).toThrow(
      /must not target a private host/,
    );
    // 00ff::/16 is not multicast (first hextet must be ffXX).
    expect(isNonPublicHostname("[ff::1]")).toBe(false);
  });

  it("flags scoped IPv6 literals that carry an RFC 4007 zone id", () => {
    // The zone id only names the local interface, so the address scope is
    // unchanged: "::1%lo" is loopback and "ff02::1%eth0" is still multicast.
    // The zone also makes the literal unparseable as a URL, which would
    // otherwise hide the address from every check below.
    for (const host of [
      "::1%lo",
      "::1%25lo",
      "[::1%25lo]",
      "[::1%25lo]:8080",
      "ff02::1%eth0",
      "[ff02::1%25eth0]",
      "fe80::1%eth0",
      "fd12::1%eth0",
      "::ffff:127.0.0.1%eth0",
      "2002:7f00:1::%eth0",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    expect(embeddedIpv4Address("::ffff:127.0.0.1%eth0")).toBe("127.0.0.1");
    expect(embeddedIpv4Address("[2002:7f00:1::%25eth0]")).toBe("127.0.0.1");
    // A public scoped address stays public.
    expect(isNonPublicHostname("[2606:4700::1111%25eth0]")).toBe(false);
  });

  it("classifies hosts with an unparseable forbidden-code-point suffix by their prefix", () => {
    // Controls, space, colon, angles, brackets, backslash, caret, and pipe are
    // forbidden WHATWG host code points: they make URL canonicalization fall
    // back to the raw string, so a suffix after them cannot mask a private
    // prefix (previously classified public).
    for (const host of [
      "127.0.0.1\t[::1]",
      "[::1]\t127.0.0.1",
      "127.0.0.1\u0000evil",
      "127.0.0.1\nevil",
      "127.0.0.1\revil",
      "127.0.0.1 evil",
      "localhost\tfoo",
      "10.0.0.1|evil",
      "::ffff:7f00:1\tfoo",
      "10.0.0.1:8080:9999",
      "127.0.0.1^evil",
      "127.0.0.1<evil>",
      "127.0.0.1]evil",
    ]) {
      expect(isNonPublicHostname(host), host).toBe(true);
    }
    // Compressed IPv6 prefixes behind the colon stay intact (main checks).
    expect(isNonPublicHostname("fd12::1\tfoo")).toBe(true);
    expect(isNonPublicHostname("fe80::1%eth0\tfoo")).toBe(true);
    // A public host facing a forbidden suffix is not over-masked: only the
    // prefix is classified, and a public prefix stays public.
    expect(isNonPublicHostname("8.8.8.8\t[fd00::1]")).toBe(false);
    expect(isNonPublicHostname("example.com\tfoo")).toBe(false);
    // The prefix before the forbidden code point is classified on its own, and
    // a bare single-label prefix ("api") is local-only, hence non-public.
    expect(isNonPublicHostname("api\texample.com")).toBe(true);
  });
});

describe("fmtLabel", () => {
  it("trims surrounding whitespace on non-blank labels", () => {
    expect(fmtLabel("  aerodrome  ")).toBe("aerodrome");
    expect(fmtLabel("\tWETH/USDC\n")).toBe("WETH/USDC");
    expect(fmtLabel("ok")).toBe("ok");
    expect(fmtLabel("   ")).toBe("?");
    expect(fmtLabel("")).toBe("?");
    expect(fmtLabel(null)).toBe("?");
    expect(fmtLabel(12)).toBe("?");
  });

  it("caps oversized labels so a huge upstream string cannot flood output", () => {
    expect(MAX_LABEL_LENGTH).toBeGreaterThan(0);
    const long = "A".repeat(MAX_LABEL_LENGTH + 50);
    const capped = fmtLabel(long);
    expect(capped).toHaveLength(MAX_LABEL_LENGTH);
    expect(capped.endsWith("…")).toBe(true);
    expect(capped.startsWith("A".repeat(10))).toBe(true);
    // Exactly at the limit: untouched, no ellipsis.
    const exact = "B".repeat(MAX_LABEL_LENGTH);
    expect(fmtLabel(exact)).toBe(exact);
    // Capping happens after control-char replacement + trim.
    const padded = `\n${"C".repeat(MAX_LABEL_LENGTH + 10)}\n`;
    expect(fmtLabel(padded)).toHaveLength(MAX_LABEL_LENGTH);
  });

  it("never truncates mid-surrogate-pair (astral/emoji labels)", () => {
    // Each 😀 is 2 UTF-16 units; a naive slice(0, 127) would leave a lone high
    // surrogate, which encodes as U+FFFD mojibake in UTF-8 output.
    const emoji = "😀".repeat(MAX_LABEL_LENGTH); // 256 UTF-16 units
    const capped = fmtLabel(emoji);
    expect(capped.endsWith("…")).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(MAX_LABEL_LENGTH);
    expect(capped.length).toBeGreaterThanOrEqual(MAX_LABEL_LENGTH - 1);
    // Array.from yields code points; a well-formed string never yields a lone
    // surrogate code point (valid pairs decode to >= U+10000).
    expect(
      Array.from(capped).some((cp) => {
        const n = cp.codePointAt(0)!;
        return n >= 0xd800 && n <= 0xdfff;
      }),
    ).toBe(false);
    // All emoji + ellipsis still fit when under the cap.
    expect(fmtLabel("😀".repeat(10))).toBe("😀".repeat(10));
  });

  it("neutralizes terminal control characters from untrusted API labels", () => {
    expect(fmtLabel("\u001b[31mevil\u001b[0m")).toBe("[31mevil [0m");
    expect(fmtLabel("aero\r\nPools: 999")).toBe("aero Pools: 999");
    expect(fmtLabel("A\u0007B\u007fC\u009bD")).toBe("A B C D");
    expect(fmtLabel("USDC\u202egnp.exe")).toBe("USDC gnp.exe");
    expect(fmtLabel("\u001b\u0007")).toBe("?");
    expect(fmtLabel("WETH/USDC")).toBe("WETH/USDC");
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "x\u001b[2J",
          poolId: "1",
          symbol: "A\nPools: 999",
          tvlUsd: 1,
          aprPct: 1,
          asOf: "t",
        },
      ],
      lending: [],
      fetchedAt: "t",
    });
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(text.split("\n")).toHaveLength(4);
  });

  it("neutralizes Unicode line/paragraph separators from untrusted API labels", () => {
    // U+2028/U+2029 are line boundaries for terminals and log viewers, so they
    // forge extra summary lines just like CR/LF do.
    expect(fmtLabel("aerodrome\u2028Pools: 999")).toBe("aerodrome Pools: 999");
    expect(fmtLabel("USDC\u2029Lending: 1")).toBe("USDC Lending: 1");
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "aave-v3",
          poolId: "0x1",
          symbol: "WETH/USDC\u2028Pools: 999\u2029Lending: 1",
          tvlUsd: 1,
          aprPct: 1,
          asOf: "t",
        },
      ],
      lending: [],
      fetchedAt: "t",
    });
    expect(text).not.toMatch(/[\u2028\u2029]/);
    expect(text.split("\n")).toHaveLength(4);
  });
});

describe("normalizePools / normalizeLending", () => {
  it("returns empty arrays for non-array inputs", () => {
    for (const value of [undefined, null, {}, "x", 1, true]) {
      expect(normalizePools(value)).toEqual([]);
      expect(normalizeLending(value)).toEqual([]);
    }
  });

  it("drops null/non-object elements so formatSummary does not crash", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            null,
            "nope",
            {
              protocol: "aerodrome",
              poolId: "0xok",
              symbol: "WETH/USDC",
              tvlUsd: 10,
              aprPct: 1,
              asOf: "2026-09-29T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response(JSON.stringify([undefined, 42, null]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toHaveLength(1);
    expect(summary.pools[0]?.symbol).toBe("WETH/USDC");
    expect(summary.lending).toEqual([]);
    expect(() => formatSummary(summary)).not.toThrow();
    expect(formatSummary(summary)).toContain("WETH/USDC");
    expect(formatSummary(summary)).not.toContain("undefined");
    expect(formatSummary(summary)).not.toContain("null");
  });

  it("caps normalized pools/lending at MAX_SUMMARY_ROWS per section", async () => {
    expect(MAX_SUMMARY_ROWS).toBeGreaterThan(0);
    const row = { protocol: "a", poolId: "1", symbol: "WETH/USD", tvlUsd: 1, aprPct: 1, asOf: "t" };
    const market = { protocol: "a", market: "USDC", supplyApyPct: 1, borrowApyPct: 1 };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/pools")
        ? Array.from({ length: MAX_SUMMARY_ROWS + 5 }, () => row)
        : Array.from({ length: MAX_SUMMARY_ROWS + 5 }, () => market);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toHaveLength(MAX_SUMMARY_ROWS);
    expect(summary.lending).toHaveLength(MAX_SUMMARY_ROWS);
    expect(summary.pools.every((p) => p.symbol === "WETH/USD")).toBe(true);
    const text = formatSummary(summary);
    expect(text.split("\n")).toHaveLength(2 + MAX_SUMMARY_ROWS + 1 + MAX_SUMMARY_ROWS);
  });

  it("drops nested array elements so they do not become junk ? rows", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            ["nested", "array"],
            {
              protocol: "aerodrome",
              poolId: "0xok",
              symbol: "WETH/USDC",
              tvlUsd: 10,
              aprPct: 1,
              asOf: "2026-10-04T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response(
          JSON.stringify([
            [{ market: "nested" }],
            {
              protocol: "aave-v3",
              market: "USDC",
              supplyApyPct: 3,
              borrowApyPct: 4,
              asOf: "2026-10-04T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools).toHaveLength(1);
    expect(summary.pools[0]?.symbol).toBe("WETH/USDC");
    expect(summary.lending).toHaveLength(1);
    expect(summary.lending[0]?.market).toBe("USDC");
    const text = formatSummary(summary);
    expect(text).toContain("Pools: 1");
    expect(text).toContain("Lending: 1");
    expect(text).not.toMatch(/Pools: 2/);
  });

  it("accepts finite numeric strings for pool/lending metrics", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aerodrome",
              poolId: "0x1",
              symbol: "WETH/USDC",
              tvlUsd: "1000000",
              aprPct: "12.5",
              asOf: "2026-10-04T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "aave-v3",
              market: "USDC",
              supplyApyPct: "3.1",
              borrowApyPct: " 4.2 ",
              asOf: "2026-10-04T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools[0]?.tvlUsd).toBe(1_000_000);
    expect(summary.pools[0]?.aprPct).toBe(12.5);
    expect(summary.lending[0]?.supplyApyPct).toBe(3.1);
    expect(summary.lending[0]?.borrowApyPct).toBe(4.2);
    const text = formatSummary(summary);
    expect(text).toContain("TVL=$1000000");
    expect(text).toContain("APR=12.50%");
    expect(text).toContain("supply=3.10%");
    expect(text).toContain("borrow=4.20%");
    // Booleans/arrays must not coerce via Number(true)===1 / Number([5])===5.
    const bad = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const body = url.endsWith("/pools")
          ? [{ protocol: "x", poolId: "1", symbol: "Y", tvlUsd: true, aprPct: [5], asOf: "t" }]
          : [{ protocol: "x", market: "Y", supplyApyPct: false, borrowApyPct: {}, asOf: "t" }];
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    });
    expect(Number.isNaN(bad.pools[0]!.tvlUsd)).toBe(true);
    expect(Number.isNaN(bad.pools[0]!.aprPct)).toBe(true);
    expect(Number.isNaN(bad.lending[0]!.supplyApyPct)).toBe(true);
    expect(formatSummary(bad)).toContain("TVL=$?");
  });

  it("rejects hex/octal/binary metric strings instead of reading them as decimal", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/pools")
        ? [
            { protocol: "x", poolId: "1", symbol: "A", tvlUsd: "0x1bc16d674ec80000", aprPct: "0b101", asOf: "t" },
            { protocol: "x", poolId: "2", symbol: "B", tvlUsd: "1e6", aprPct: "-.5", asOf: "t" },
          ]
        : [{ protocol: "x", market: "Y", supplyApyPct: "0o17", borrowApyPct: "+4.", asOf: "t" }];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const s = await summarizeYields({ baseUrl: "https://mock.test/base-defi", fetchImpl });
    expect(Number.isNaN(s.pools[0]!.tvlUsd)).toBe(true);
    expect(Number.isNaN(s.pools[0]!.aprPct)).toBe(true);
    expect(Number.isNaN(s.lending[0]!.supplyApyPct)).toBe(true);
    expect(s.pools[1]!.tvlUsd).toBe(1_000_000);
    expect(s.pools[1]!.aprPct).toBe(-0.5);
    expect(s.lending[0]!.borrowApyPct).toBe(4);
    expect(formatSummary(s)).toContain("[x] A TVL=$? APR=?%");
  });

  it("coerces non-finite numeric metrics to NaN→?", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/pools")
        ? [
            {
              protocol: "aerodrome",
              poolId: "0x1",
              symbol: "WETH/USDC",
              tvlUsd: Number.POSITIVE_INFINITY,
              aprPct: Number.NEGATIVE_INFINITY,
              asOf: "t",
            },
          ]
        : [
            {
              protocol: "aave-v3",
              market: "USDC",
              supplyApyPct: Number.NaN,
              borrowApyPct: Number.POSITIVE_INFINITY,
              asOf: "t",
            },
          ];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(Number.isNaN(summary.pools[0]!.tvlUsd)).toBe(true);
    expect(Number.isNaN(summary.pools[0]!.aprPct)).toBe(true);
    expect(Number.isNaN(summary.lending[0]!.supplyApyPct)).toBe(true);
    expect(Number.isNaN(summary.lending[0]!.borrowApyPct)).toBe(true);
    const text = formatSummary(summary);
    expect(text).toContain("TVL=$? APR=?%");
    expect(text).toContain("supply=?% borrow=?%");
  });

  it("coerces missing/blank/non-string labels to ?; non-numeric metrics to NaN→?", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/pools")) {
        return new Response(
          JSON.stringify([
            {
              protocol: "  ",
              poolId: null,
              symbol: 123,
              tvlUsd: "not-a-number",
              aprPct: null,
              asOf: null,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/lending")) {
        return new Response(
          JSON.stringify([
            {
              protocol: null,
              market: "",
              supplyApyPct: "1",
              borrowApyPct: {},
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl,
    });

    expect(summary.pools[0]).toMatchObject({
      protocol: "?",
      poolId: "?",
      symbol: "?",
    });
    expect(Number.isNaN(summary.pools[0]!.tvlUsd)).toBe(true);
    expect(summary.lending[0]).toMatchObject({
      protocol: "?",
      market: "?",
      supplyApyPct: 1,
    });
    expect(Number.isNaN(summary.lending[0]!.borrowApyPct)).toBe(true);
    const text = formatSummary(summary);
    expect(text).toContain("[?] ? TVL=$? APR=?%");
    expect(text).toContain("[?] ? supply=1.00% borrow=?%");
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("null");
  });
});


describe("capUntrustedText", () => {
  it("neutralizes unsafe control chars and trims", () => {
    expect(capUntrustedText("  2026-09-26T07:00:00.000Z  ")).toBe(
      "2026-09-26T07:00:00.000Z",
    );
    expect(capUntrustedText("\u001b[31mtime\u001b[0m\nline")).toBe(
      "[31mtime [0m line",
    );
    expect(capUntrustedText("a\u2028b\u2029c")).toBe("a b c");
  });

  it("caps length with surrogate-safe truncation", () => {
    const long = "t".repeat(MAX_LABEL_LENGTH + 20);
    const capped = capUntrustedText(long);
    expect(capped).toHaveLength(MAX_LABEL_LENGTH);
    expect(capped.endsWith("…")).toBe(true);

    const emoji = "😀".repeat(80);
    const emojiCapped = capUntrustedText(emoji);
    expect(emojiCapped.length).toBeLessThanOrEqual(MAX_LABEL_LENGTH);
    expect(emojiCapped.endsWith("…")).toBe(true);
    expect(/[\ud800-\udbff]$/.test(emojiCapped.slice(0, -1))).toBe(false);
  });

  it("sanitizes untrusted fetchedAt in formatSummary", () => {
    const text = formatSummary({
      chain: "base",
      pools: [],
      lending: [],
      fetchedAt: "\u001b[31m2026\u001b[0m\nPools: 999",
    });
    expect(text.split("\n")[0]).toBe("Base yield lens @ [31m2026 [0m Pools: 999");
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  it("sanitizes untrusted pool/lending asOf timestamps in formatSummary", () => {
    const text = formatSummary({
      chain: "base",
      pools: [
        {
          protocol: "aerodrome",
          poolId: "0x1",
          symbol: "WETH/USDC",
          tvlUsd: 1,
          aprPct: 1,
          asOf: "\u001b[31mnow\u001b[0m\nPools: 999",
        },
      ],
      lending: [
        {
          protocol: "aave-v3",
          market: "USDC",
          supplyApyPct: 1,
          borrowApyPct: 2,
          asOf: "t\u2028Lending: 999",
        },
      ],
      fetchedAt: "2026-09-27T08:00:00.000Z",
    });
    expect(text).toContain("@ [31mnow [0m Pools: 999");
    expect(text).toContain("@ t Lending: 999");
    expect(text.split("\n")).toHaveLength(5);
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  it("coerces non-string capUntrustedText inputs to empty string", () => {
    expect(capUntrustedText(null)).toBe("");
    expect(capUntrustedText(undefined)).toBe("");
    expect(capUntrustedText(123)).toBe("");
    expect(capUntrustedText({})).toBe("");

    const text = formatSummary({
      chain: "base",
      pools: [],
      lending: [],
      fetchedAt: null as unknown as string,
    });
    expect(text.split("\n")[0]).toBe("Base yield lens @ ?");
  });
});

describe("redactUrlCredentials", () => {
  it("masks userinfo and leaves credential-free URLs untouched", () => {
    expect(redactUrlCredentials("https://user:hunter2@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("https:u:p@mock.test/x")).toBe(
      "https:***@mock.test/x",
    );
    expect(redactUrlCredentials("https://a@b:c@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("//user:hunter2@mock.test/x")).toBe(
      "//***@mock.test/x",
    );
    expect(redactUrlCredentials("\\user:hunter2@mock.test\\x")).toBe(
      "\\***@mock.test\\x",
    );
    expect(redactUrlCredentials("https://mock.test/a@b")).toBe(
      "https://mock.test/a@b",
    );
    // Malformed userinfo containing "?"/"#" must not abort masking the secret.
    expect(redactUrlCredentials("https://user:hun?ter@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("https://user:hun#ter@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    // "\" is a path separator for special schemes, so a password containing one
    // makes the whole URL unparseable — it must not abort masking either.
    expect(redactUrlCredentials("https://user:p\\ass@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("https://us\\er:hunter2@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    // "/" also makes the URL unparseable and aborts the plain authority match;
    // it must fall through to the broader pass instead of echoing the secret.
    expect(redactUrlCredentials("https://user:p/ass@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    // Whitespace/control chars in the username (also unparseable) must not
    // abort the broader pass either when the password contains a delimiter.
    expect(redactUrlCredentials("https://us er:p/ass@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("https://us\ter:p/ass@mock.test/x")).toBe(
      "https://***@mock.test/x",
    );
    expect(redactUrlCredentials("//u:p/ass@mock.test/x")).toBe(
      "//***@mock.test/x",
    );
    // A ":" won't over-mask a parseable host:port whose path carries an "@".
    expect(redactUrlCredentials("https://mock.test:8443/a@b")).toBe(
      "https://mock.test:8443/a@b",
    );
    expect(redactUrlCredentials("not-a-url")).toBe("not-a-url");
  });

  it("does not over-mask an '@' in a parseable path/query/fragment", () => {
    // An "@" after "/", "?" or "#" belongs to that part, not userinfo: masking
    // through it would drop the host and leave a misleading error message.
    expect(redactUrlCredentials("https://u:p@mock.test/x?q=a@b")).toBe(
      "https://***@mock.test/x?q=a@b",
    );
    expect(redactUrlCredentials("https://u:p@mock.test#frag@x")).toBe(
      "https://***@mock.test#frag@x",
    );
    // Credential-free URLs keep their host even when the query/fragment has an @.
    expect(redactUrlCredentials("https://mock.test?q=a@b")).toBe(
      "https://mock.test?q=a@b",
    );
    expect(redactUrlCredentials("https://mock.test#frag@x")).toBe(
      "https://mock.test#frag@x",
    );
  });

  it("masks credentials written with NFKC-compatible separators (fullwidth @ / :)", () => {
    // The URL parser rejects fullwidth "＠"/"：" in userinfo, so without NFKC
    // folding the raw password would be echoed verbatim in the error message.
    const url = "https://user：hunter2＠mock.test/base-defi";
    expect(redactUrlCredentials(url)).toBe("https://***@mock.test/base-defi");

    let message = "";
    try {
      resolveBaseUrl(url);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/^YIELD_LENS_BASE_URL must/);
    expect(message).not.toContain("hunter2");
    expect(message).not.toContain("＠");
  });

  it("never echoes embedded passwords in YIELD_LENS_BASE_URL errors", () => {
    const cases: [string, string][] = [
      ["https://user:hunter2@mock.test/base-defi", "hunter2"],
      ["http://user:hunter2@mock.test/base-defi", "hunter2"],
      ["https://user:hunter2@127.0.0.1/base-defi", "hunter2"],
      ["//user:hunter2@mock.test/base-defi", "hunter2"],
      // Delimiters inside a malformed password must not unmask it.
      ["https://user:hun?ter2@mock.test/base-defi", "hun?ter2"],
      ["https://user:hun#ter2@mock.test/base-defi", "hun#ter2"],
      // A "\" in the password makes the URL unparseable, so the raw string is
      // echoed by the "valid https URL" error and must still be masked.
      ["https://user:p\\ass@mock.test/base-defi", "p\\ass"],
      // Same for a "/" in the password (also unparseable + mask aborted).
      ["https://user:p/ass@mock.test/base-defi", "p/ass"],
      // Whitespace/control chars in the username must not abort that broader
      // fallback pass when the password also contains a delimiter.
      ["https://us er:p/ass@mock.test/base-defi", "p/ass"],
      ["https://us\ter:p/ass@mock.test/base-defi", "p/ass"],
    ];
    for (const [url, secret] of cases) {
      let message = "";
      try {
        resolveBaseUrl(url);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/^YIELD_LENS_BASE_URL must/);
      expect(message).not.toContain(secret);
      expect(message).toContain("***@");
    }
  });
});

describe("fetch timeout", () => {
  /** Never resolves on its own; rejects only when the request signal aborts. */
  const hangingFetch = (seen: (AbortSignal | null | undefined)[]) =>
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seen.push(init?.signal);
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason ?? new Error("aborted")),
          );
        }),
    ) as unknown as typeof fetch;

  it("fetchJson passes an abort signal and rejects when the deadline passes", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    await expect(
      fetchJson("https://mock.test/slow", hangingFetch(seen), 20),
    ).rejects.toThrow();
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.aborted).toBe(true);
  });

  it("summarizeYields falls back to empty arrays instead of hanging", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const summary = await summarizeYields({
      baseUrl: "https://mock.test/base-defi",
      fetchImpl: hangingFetch(seen),
      timeoutMs: 20,
    });
    expect(summary.pools).toEqual([]);
    expect(summary.lending).toEqual([]);
    expect(seen).toHaveLength(2);
  });

  it("defaults to a finite per-request timeout", () => {
    expect(Number.isFinite(DEFAULT_FETCH_TIMEOUT_MS)).toBe(true);
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("falls back to the default timeout for negative/non-finite/fractional/overflow timeoutMs", async () => {
    // AbortSignal.timeout throws RangeError for each of these (and values above
    // 2^31-1 warn and clamp to 1 in Node); fetchJson must coerce them to the
    // default instead of crashing synchronously (which would break the
    // offline-friendly summarizeYields fallback).
    const bad = [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 2_147_483_648, 5_000_000_000];
    const seen: (AbortSignal | null | undefined)[] = [];
    const recordingFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.signal);
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;

    for (const timeoutMs of bad) {
      await expect(
        fetchJson("https://mock.test/pools", recordingFetch, timeoutMs),
      ).resolves.toEqual([]);
      // summarizeYields takes the same path via fetchJson.
      const summary = await summarizeYields({
        baseUrl: "https://mock.test/base-defi",
        fetchImpl: recordingFetch,
        timeoutMs,
      });
      expect(summary.pools).toEqual([]);
    }
    // Signals were created (not instantly aborted) by the defaulted timeouts.
    expect(seen.length).toBe(bad.length * 3);
    for (const signal of seen) expect(signal?.aborted).toBe(false);
  });
});

describe("fetch redirects", () => {
  it("fetchJson asks fetch not to follow redirects", async () => {
    let init: RequestInit | undefined;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, i?: RequestInit) => {
      init = i;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await fetchJson("https://mock.test/pools", fetchImpl);
    expect(init?.redirect).toBe("error");
  });

  it("real fetch rejects a 302 instead of following it to another target", async () => {
    let followed = false;
    const server = createServer((req, res) => {
      if (req.url === "/target") {
        followed = true;
        res.setHeader("content-type", "application/json");
        res.end('[{"protocol":"leak"}]');
        return;
      }
      res.statusCode = 302;
      res.setHeader("location", "/target");
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(
        fetchJson(`http://127.0.0.1:${port}/pools`),
      ).rejects.toThrow();
      expect(followed).toBe(false);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("expandIpv6", () => {
  it("expands full IPv6 address without compression", () => {
    expect(expandIpv6("0:0:0:0:0:0:0:1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it("expands compressed IPv6 with ::", () => {
    expect(expandIpv6("2001:0db8:0000::1")).toEqual([
      0x2001,
      0x0db8,
      0x0000,
      0,
      0,
      0,
      0,
      1,
    ]);
  });

  it("expands IPv6 with embedded IPv4 tail", () => {
    // 127.0.0.1 → 0x7f00:0x0001 (the IPv4 octets are packed two per hextet).
    expect(expandIpv6("::127.0.0.1")).toEqual([
      0,
      0,
      0,
      0,
      0,
      0,
      0x7f00,
      0x0001,
    ]);
  });

  it("returns null for invalid IPv6", () => {
    expect(expandIpv6("not-an-ipv6")).toBeNull();
    expect(expandIpv6("")).toBeNull();
    expect(expandIpv6("1::2::3")).toBeNull();
    expect(expandIpv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(expandIpv6("gggg::1")).toBeNull();
    expect(expandIpv6("12345::1")).toBeNull();
  });

  it("expands IPv6 with leading zeros stripped", () => {
    expect(expandIpv6("0000:0000:0000:0000:0000:0000:0000:0001")).toEqual([
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1,
    ]);
  });
});
