# base-yield-lens

Read-only CLI/library that fetches and summarizes **Base** DeFi pool and lending snapshots (Aerodrome / Aave-style APIs as placeholders with clear TODOs).

> **Not financial advice.** Numbers from placeholder endpoints until you wire real Base-native data sources.

## Stack
- TypeScript + pnpm
- `src/cli.ts` — CLI entry (`pnpm cli` via tsx; built bin is `base-yield-lens` → `dist/cli.js`)
- `src/lib/fetch.ts` — fetch + summarize helpers

## Run
```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm verify-pack
pnpm cli
pnpm cli -- --help
pnpm cli -- --version
```

CI (GitHub Actions, Node 22 LTS — Node 20 reached end-of-life in April 2026; workflow actions pinned to their Node 24-based majors `actions/checkout@v5`, `actions/setup-node@v5`, `pnpm/action-setup@v5`, each by its immutable full commit SHA so a moved/swapped tag can never introduce arbitrary code into CI; least-privilege `permissions: contents: read` on the workflow, and `actions/checkout` runs with `persist-credentials: false` so no checkout token lingers in `.git/config` for later steps to read) runs `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and `pnpm verify-pack` on push/PR to `main` (bump the SHA when upgrading an action).

Dev tooling (vitest 4 / vite 8) needs Node `^20.19` or `>=22.12`; the built CLI/library itself still runs on Node `>=18` (`engines`). Run `pnpm audit` after dependency changes — vitest was bumped from 2.x to `^4.1.12` because 2.x pulled in advisories for vitest, vite, esbuild, tinypool and source-map-js, and patched again from `^4.1.11` to `^4.1.12` for the `@vitest/mocker` advisories (GHSA-qxg6-89mg-rqv8, GHSA-xp26-3454-mjgp).

`pnpm typecheck` checks `src/` (build config) and also `tests/` + `vitest.config.ts` via `tsconfig.test.json` — vitest itself strips types without checking them.

Unknown CLI flags and empty/whitespace-only arguments are rejected (exit 1). `--help` / `-h` print usage and `--version` / `-v` print the package version, both exiting 0. A bare `--` end-of-options marker (as forwarded by `pnpm cli -- --help`) is ignored.

After `pnpm build`, the package bin is available as `base-yield-lens` (points at `dist/cli.js`). `main`/`types`/`exports` point at `dist/lib/fetch.js` for programmatic use. `pnpm verify-pack` runs `npm pack` and asserts `dist/cli.js` + `dist/cliArgs.js` + `dist/lib/fetch.js` + `.d.ts` plus `LICENSE`/`README.md` are present (and `src/`/`tests/`/`scripts/` are not), and that packed `bin`/`main`/`types`/`exports` still point at `dist` with `files` including `dist`, `license` is MIT, `engines.node` is `>=18`, and `prepack` runs the build. Because of `prepack`, `npm pack` / `npm publish` (and `pnpm verify-pack`) build `dist/` first, so a clean checkout never ships a tarball whose bin points at a missing file.

Optional: `YIELD_LENS_BASE_URL=https://your-api.example/base-defi`

Blank or whitespace-only `YIELD_LENS_BASE_URL` falls back to the built-in placeholder base. Trailing
slashes or backslashes on the base URL are stripped so `/pools` and `/lending` paths do not double. Non-blank
values must be absolute **https** URLs with a host and without embedded credentials (`user:pass@`);
localhost / `.localhost` / `.internal` / bare single-label hostnames (no dot/TLD, e.g. `printer` or
`ip6-localhost` — resolvable only via local hosts files / LAN search domains) / `.localdomain`
(incl. the `localhost.localdomain` loopback alias from stock `/etc/hosts` files) / `.home` / `.lan` / `.corp` / `.intranet` / `.private` (RFC 6762 Appendix G private-use suffixes, none delegated in the DNS root, so they resolve only via LAN router/dnsmasq local zones) / `.mail` (ICANN name-collision TLD whose delegation was indefinitely deferred alongside `.corp`/`.home` and whose 2012-round applications were stopped in 2018, so likewise undelegated and local-only) / `home.arpa`
(RFC 8375 special-use domain for home networks) / `resolver.arpa` (RFC 9462, discovery of the designated local DNS resolver) / `service.arpa` (RFC 9665, DNS-SD service registration) / `ipv4only.arpa` (RFC 8880, answers synthesized locally by DNS64 resolvers) / `6tisch.arpa` (RFC 9031, CoAP Uri-Host resolved by the local 6TiSCH join proxy) / `eap.arpa` (RFC 9965, EAP provisioning realm that must not be looked up in DNS, incl. deprecated `eap-noob.arpa`) — the IANA locally-served special-use `.arpa` zones, answered only by the local resolver
/ `metadata.goog` (GCP metadata-server shortcut host resolving to link-local `169.254.169.254` on GCE VMs)
/ `.onion` (RFC 7686 special-use domain, reachable only via a local Tor resolver)
/ `.alt` (RFC 9476 special-use domain for locally defined alternative names)
/ `.i2p` (I2P pseudo-TLD, undelegated in the DNS root and resolved only via a local I2P addressbook/resolver)
/ private-network / 0.0.0.0/8 / multicast/broadcast/reserved (IPv4 224–255/4 including limited
broadcast `255.255.255.255`, IPv6 `ff00::/8`) / IANA special-purpose (192.0.0/24, TEST-NETs,
benchmarking 198.18/15, deprecated 6to4 relay anycast 192.88.99/24, AMT relay anycast 192.52.193/24,
AS112 nameserver-redirection anycast 192.31.196/24 and 192.175.48/24, IPv6 PCP/TURN anycast 2001:1::/32,
IPv6 AS112-v6 2001:4:112::/48,
IPv6 Direct Delegation AS112 2620:4f:8000::/48, IPv6 documentation prefixes 2001:db8::/32 and
3fff::/20, IPv6 discard-only 100::/64, IPv6 dummy
100:0:0:1::/64, IPv6 benchmarking 2001:2::/48, IPv6 ORCHID prefixes 2001:10::/28 and 2001:20::/28,
IPv6 Drone Remote ID Protocol Entity Tags 2001:30::/28, IPv6 Segment Routing SIDs 5f00::/16, IPv6
Automatic Multicast Tunneling 2001:3::/32) / CGNAT (100.64/10) / bracketed IPv6 ULA (`fc00::/7`) /
deprecated site-local (`fec0::/10`) / link-local (`fe80::/10`) / unspecified `::` / IPv4-mapped IPv6
(`::ffff:`) / IPv4-translated (`::ffff:0:`) / IPv4-compatible (`::a.b.c.d`) / NAT64 (`64:ff9b::/96`,
local-use `64:ff9b:1::/48`) / 6to4 (`2002::/16`, which embeds the IPv4 gateway in hextets 1-2) /
Teredo (`2001::/32`, which embeds the server IPv4 in hextets 2-3) private hosts are rejected (IPv4
range checks apply to IP literals only, so DNS names like `10.api.example.com` are allowed; the
exported `isNonPublicHostname` canonicalizes raw input the way `new URL()` does, so
shorthand/hex/octal/integer IPv4 such as `127.1` or `2130706433` and uncompressed IPv6 such as
`0:0:0:0:0:0:0:1` are caught too, malformed numeric-final hosts that `new URL()` rejects as attempted
IPv4 literals (octets above 255 such as `999.999.999.999`, extra parts like `1.2.3.4.5`, or a numeric
final label like `example.123`) fail closed instead of passing as DNS names, and an optional authority port (`127.0.0.1:8080`,
`[fd12::1]:8080`, as in a `Host` header or `URL.host`) is ignored so the host itself is still
checked; an RFC 4007 scoped IPv6 literal such as `::1%lo` or `[ff02::1%25eth0]` is classified by its
address, since the zone id only names the local interface and would otherwise make the literal
unparseable and slip past the checks); query strings and hashes are rejected, including a bare
trailing `?` or `#` (they would break `/pools` and `/lending` path joining); otherwise the CLI exits
with a clear error. Error messages mask any embedded `user:pass@` as `***@` (even when a `?`, `#`,
`/`, or `\` delimiter sits inside a malformed password, or whitespace/control characters sit
inside the username, which would otherwise abort the match and
print the raw, unparseable URL; for a parseable URL the plain pass stops at `/`, `?` or `#`, so an
`@` in its path/query/fragment is not mistaken for userinfo and the host stays in the message, while
the broader fallback pass is scoped to unparseable URLs only) so secrets are not echoed to
stderr/logs (also applied to `fetchJson` HTTP error messages, since it is exported, and to
fetch-level failures such as undici's `Failed to parse URL from <input>`, which embeds the raw input
and is reported as a generic masked `Request to <url> failed` line, keeping only a secret-free Node
errno code like `ECONNREFUSED` for debugging; the same masked `Request to <url> failed` line is emitted
for failures raised while streaming the response body, e.g. undici's `terminated` mid-read). Since
these errors echo the untrusted argv flag or `YIELD_LENS_BASE_URL` value, all CLI stderr output also
replaces control characters (ANSI escapes, C0/CR/LF/BEL, DEL, C1, Unicode line/paragraph separators,
bidi overrides) with spaces, the same neutralization used on API labels, so an attacker-crafted argv
or env value cannot rewrite terminal colors or forge extra error lines.

When the API is unreachable, hangs past the per-request timeout (10 s, `DEFAULT_FETCH_TIMEOUT_MS`;
override via `summarizeYields({ timeoutMs })`, and a negative/non-finite/fractional override falls
back to the default instead of crashing), returns non-OK, redirects (30x is not followed, so a
redirect cannot bypass the https/private-host checks above), sends an oversized body (response
bodies are capped at `MAX_RESPONSE_BYTES` = 2 MB — a declared `content-length` header is rejected
before reading, and the body is otherwise streamed and cancelled as soon as the byte count exceeds
the cap, so a hostile chunked/unknown-length response cannot flood the heap before JSON parsing),
sends malformed JSON, or a non-array body, the CLI still prints a summary with **empty**
pools/lending arrays (offline-friendly fallback) plus the disclaimer about placeholder APIs.
Null/non-object/array elements are dropped; missing or blank string labels render as `?`;
surrounding whitespace on labels is trimmed, and control characters (ANSI escapes, CR/LF, BEL, C1,
bidi overrides) inside API labels are replaced with spaces so an upstream response cannot rewrite
the terminal or forge extra summary lines (the same neutralization is applied to `asOf` timestamps
and `fetchedAt`, which are also untrusted API/summary strings, and both are capped at 128 characters
like labels). Labels are also hard-capped at 128 characters (`MAX_LABEL_LENGTH`, truncated with `…`,
never mid-surrogate-pair so emoji/astral labels do not become U+FFFD mojibake) so a huge upstream
string cannot flood stdout/logs, and each summary section is capped at `MAX_SUMMARY_ROWS` (1,000)
rows so thousands of tiny records packed into a single response cannot produce tens of thousands of
summary lines (the cap is applied both when normalizing responses and when `formatSummary` renders,
so a caller-built summary object is capped too). Finite decimal numeric strings, including exponent notation (e.g. `1e6`, `-.5`), are
accepted for metrics (hex/octal/binary strings such as `0x…` raw on-chain quantities are not
reinterpreted as decimal); non-finite (or non-numeric) fields render as `?` instead of `NaN`.

## Scope
- Base chain focus
- No signing / no transactions
- Honest scaffolding for a caretaker agent to grow

MIT
