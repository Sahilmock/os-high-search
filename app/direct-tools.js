const cp = require("node:child_process");
const dns = require("node:dns");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
// The adapter maps internal diagnostics to fixed provider responses.
class ToolError extends Error {}
class Declined extends Error {}

const search = "https://html.duckduckgo.com/html/";
const string = { type: "string" };
const integer = (maximum) => ({ type: "integer", minimum: 1, maximum });
function tool(name, description, properties, required) {
  return {
    type: "function",
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required: [required],
      additionalProperties: false,
    },
  };
}
const directTools = [
  tool(
    "web_search",
    "Search public websites. Send only public search terms. Returns titles and URLs.",
    { query: string, maxResults: integer(15) },
    "query",
  ),
  tool(
    "fetch_url",
    "Read a public HTTPS page as untrusted text. Fetch independent articles together.",
    { url: string, maxChars: integer(12000) },
    "url",
  ),
  tool(
    "run_terminal",
    "Run one non-interactive command. Output goes to this conversation. No secrets. Omit cwd to continue in the same shell. Explicit cwd must be absolute and local.",
    { command: string, cwd: string, timeoutMs: integer(600000) },
    "command",
  ),
  tool(
    "plan",
    "Set or update the terminal task checklist. Send all items in order. completed is the count verified from the start. Never include secrets.",
    {
      items: { type: "array", items: string, minItems: 1, maxItems: 40 },
      completed: { type: "integer", minimum: 0, maximum: 40 },
    },
    "items",
  ),
];
const fileTools = [
  tool(
    "read_file",
    "Read the one preselected project JSON file before editing.",
    { path: string },
    "path",
  ),
  tool(
    "edit_file",
    "Replace a unique literal in the last read JSON file. A backup is saved.",
    { path: string, before: string, after: string },
    "path",
  ),
];
fileTools[1].parameters.required.push("before", "after");
function check(value, max) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw new ToolError("Invalid tool input.");
  return value;
}
function checkCommand(value, max) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/[\t\n\r]/g, ""))
  )
    throw new ToolError("Invalid tool input.");
  return value;
}
function validateDirect(name, args) {
  const spec = [...directTools, ...fileTools].find(
    (t) => t.name === name,
  )?.parameters;
  if (
    !spec ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    spec.required.some((key) => !Object.hasOwn(args, key))
  )
    throw new ToolError("Invalid tool call.");
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(spec.properties, key))
      throw new ToolError("Unexpected argument.");
    const field = spec.properties[key];
    if (field.type === "array") {
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.length > field.maxItems
      )
        throw new ToolError("Invalid plan.");
      for (const item of value) check(item, 160);
    } else if (field.type === "integer") {
      if (
        !Number.isSafeInteger(value) ||
        value < field.minimum ||
        value > field.maximum
      )
        throw new ToolError("Invalid tool limit.");
    } else if (name === "run_terminal" && key === "command")
      checkCommand(value, 4096);
    else check(value, key === "query" ? 512 : 4096);
  }
  if (name === "fetch_url") publicURL(args.url);
  if (name === "plan" && args.completed > args.items.length)
    throw new ToolError("Invalid plan.");
  if (args.cwd && (!path.isAbsolute(args.cwd) || /^[\\/]{2}/.test(args.cwd)))
    throw new ToolError("Use an absolute local directory.");
}
function publicURL(input) {
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes(".") ||
    net.isIP(url.hostname) ||
    /(^|\.)(localhost|internal|local|lan|home|arpa)\.?$/i.test(url.hostname)
  )
    throw new ToolError("Only public HTTPS addresses are supported.");
  url.hash = "";
  return url;
}
// Validate the actual socket address, not a separate DNS preflight. Never
// forward cookies, proxy credentials or other application headers.
const reserved = new net.BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [ip, bits] = cidr.split("/");
  reserved.addSubnet(ip, Number(bits));
}
function lookup(host, options, done) {
  dns.lookup(host, { family: 4 }, (err, ip) => {
    if (err || !net.isIPv4(ip) || reserved.check(ip))
      return done(new ToolError("Public address unavailable."));
    done(null, ip, 4);
  });
}
// A per-fetch dispatcher keeps address filtering local to these requests.
// Node's default fetch dispatcher has no per-call lookup option.
function transport(post) {
  return {
    directOnly: true,
    dispatch({ origin, path: resource }, handler) {
      const url = publicURL(String(origin));
      const req = https.request(url, {
        path: resource,
        method: post?.method ?? "GET",
        agent: false,
        family: 4,
        lookup,
        headers: {
          accept: "text/html,text/plain,application/xhtml+xml",
          "accept-encoding": "identity",
          "user-agent": "Opensky/0.9",
          ...post?.headers,
        },
      });
      let ended = false;
      const failed = (err) => {
        if (!ended) {
          ended = true;
          handler.onError(err);
        }
      };
      req.on("error", failed);
      handler.onConnect((err) => req.destroy(err));
      req.on("response", (res) => {
        res.on("error", failed);
        const resume = () => res.resume();
        if (
          handler.onHeaders(
            res.statusCode,
            res.rawHeaders.map((s) => Buffer.from(s)),
            resume,
            res.statusMessage,
          ) === false
        )
          res.pause();
        res.on("data", (data) => {
          if (!handler.onData(data)) res.pause();
        });
        res.on("end", () => {
          if (!ended) {
            ended = true;
            handler.onComplete([]);
          }
        });
      });
      req.end(post?.body);
      return true;
    },
  };
}
const publicTransport = transport();
async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > 2 * 1024 * 1024)
      throw new ToolError("Page too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function challenged(status, html) {
  return (
    status === 202 ||
    /id=["'](?:challenge-form|anomaly-form)["']|anomaly-modal__|<title>[^<]*(?:captcha|just a moment)|class=["'][^"']*(?:g-recaptcha|h-captcha)|verify (?:that )?you are (?:a )?human/i.test(
      html,
    )
  );
}
async function page(input, signal) {
  const timeout = AbortSignal.timeout(8000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let url = publicURL(input);
  for (let hop = 0; hop <= 4; hop++) {
    stop.throwIfAborted();
    const res = await fetch(url.href, {
      signal: stop,
      dispatcher: publicTransport,
      redirect: "manual",
      credentials: "omit",
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) throw new ToolError("Missing redirect.");
      url = publicURL(new URL(location, url));
      continue;
    }
    const type = res.headers.get("content-type");
    if (
      !res.ok ||
      !res.body ||
      (type && !/^(text\/(html|plain)|application\/xhtml\+xml)\b/i.test(type))
    ) {
      await res.body?.cancel();
      throw new ToolError("Page unavailable.");
    }
    const html = await readText(res);
    if (challenged(res.status, html))
      throw new ToolError("Page requires verification.");
    return { url: url.href, html };
  }
  throw new ToolError("Too many redirects.");
}
const entities = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
function decode(text) {
  return text.replace(
    /&(amp|lt|gt|quot|apos|nbsp|#x[\da-f]+|#\d+);/gi,
    (raw, key) => {
      if (key[0] !== "#") return entities[key.toLowerCase()];
      const n = Number(key.slice(1).replace(/^x/i, "0x"));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    },
  );
}
function inactive(html) {
  return html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    " ",
  );
}
function plain(html) {
  return decode(html.replace(/<[^<>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}
function apiHits(rows, maxResults) {
  const results = [],
    seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      const url = publicURL(row.url ?? row.link).href;
      const title = plain(row.title).slice(0, 300);
      if (!title || seen.has(url) || url.length > 4096) continue;
      seen.add(url);
      results.push({
        title,
        url,
        snippet: plain(inactive(row.content ?? row.snippet ?? "")).slice(
          0,
          1000,
        ),
      });
      if (results.length === maxResults) break;
    } catch {
      continue;
    }
  }
  return results;
}
async function web_search(args, { signal, env = process.env } = {}) {
  validateDirect("web_search", args);
  const { query, maxResults = 7 } = args;
  const deadline = AbortSignal.timeout(8000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const tavily = env.TAVILY_API_KEY?.trim();
  const serper = tavily ? undefined : env.SERPER_API_KEY?.trim();
  const api = !!(tavily || serper);
  const endpoints = api
    ? [
        tavily
          ? "https://api.tavily.com/search"
          : "https://google.serper.dev/search",
      ]
    : [search, "https://lite.duckduckgo.com/lite/"];
  const post = api
    ? {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(tavily
            ? { Authorization: "Bearer " + tavily }
            : { "X-API-KEY": serper }),
        },
        body: JSON.stringify(
          tavily
            ? { query, max_results: maxResults }
            : { q: query, num: maxResults },
        ),
      }
    : {
        method: "POST",
        headers: {
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.9",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ q: query }).toString(),
      };
  for (const endpoint of endpoints) {
    let status = 0,
      body = "",
      retry = false;
    try {
      stop.throwIfAborted();
      const res = await fetch(endpoint, {
        ...post,
        signal: stop,
        credentials: "omit",
        redirect: api ? "error" : "manual",
        ...(!api && { dispatcher: transport(post) }),
      });
      status = res.status;
      body = await readText(res);
      if (res.ok && !challenged(status, body)) {
        const results = api
          ? apiHits(
              JSON.parse(body)[tavily ? "results" : "organic"],
              maxResults,
            )
          : links(body, endpoint, maxResults, true);
        if (results.length) return { query, results };
        retry = !api;
      }
    } catch {
      signal?.throwIfAborted();
    }
    console.warn(
      `[opensky:web_search] status=${status} len=${body.length} results=0`,
    );
    if (!retry) break;
  }
  return { error: "search_blocked_or_empty", results: [] };
}
function links(html, base, maxResults, searching = false) {
  const origin = new URL(base).origin;
  const results = [],
    seen = new Set();
  for (const match of inactive(html).matchAll(
    /<a\b([^<>]*)>([\s\S]{0,4096}?)<\/a\s*>/gi,
  )) {
    const attrs = match[1];
    if (
      searching &&
      !/\bclass\s*=\s*["'][^"']*\b(?:result__a|result-link)\b/i.test(attrs)
    )
      continue;
    const href = /(?:^|\s)href\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const title = plain(match[2]).slice(0, 300);
    if (!href || !title) continue;
    try {
      const target = new URL(decode(href), base);
      if (
        !searching &&
        (target.origin !== origin ||
          target.search ||
          target.hash ||
          target.href === base)
      )
        continue;
      const url = publicURL(
        searching && /(^|\.)duckduckgo\.com$/.test(target.hostname)
          ? target.searchParams.get("uddg")
          : target,
      ).href;
      if (seen.has(url) || url.length > 4096) continue;
      seen.add(url);
      results.push({ title, url });
      if (results.length === maxResults) break;
    } catch {
      continue;
    }
  }
  return results;
}
async function fetch_url(args, { signal, discover = false } = {}) {
  validateDirect("fetch_url", args);
  const { url, html } = await page(args.url, signal);
  return {
    url,
    content: plain(inactive(html)).slice(0, args.maxChars ?? 6000),
    ...(discover ? { links: links(html, url, 24) } : {}),
  };
}
function terminalEnv() {
  const env = {};
  for (const key of [
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TMP",
    "TEMP",
    "TMPDIR",
    "LANG",
    "ProgramFiles",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}
function redact(s) {
  return String(s ?? "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/(https?:\/\/)[^\s/]*@/gi, "$1[redacted]@")
    .replace(
      /(?:authorization|cookie|set-cookie)\s*:\s*[^\r\n]*/gi,
      "[redacted]",
    )
    .replace(
      /(?:--?)(?:password|passwd|token|api[-_]?key|secret|access[-_]?token)\s+(?:"[^"]*"|'[^']*'|\S+)/gi,
      "[redacted]",
    )
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /(?:password|passwd|secret|token|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi,
      "[redacted]",
    )
    .replace(
      /bearer\s+\S+|\b(?:sk-|AIza|ghp_|github_pat_|tvly-)[\w-]{12,}/gi,
      "[redacted]",
    );
}
function output(text) {
  if (text.length <= 6000) return text;
  const omitted = Buffer.byteLength(text.slice(1950, -4000));
  return (
    text.slice(0, 1950) +
    "\n… " +
    omitted +
    " bytes omitted …\n" +
    text.slice(-4000)
  );
}
async function run_terminal(
  args,
  {
    approve,
    signal,
    session,
    log,
    automatic,
    record,
    completed,
    manual,
    onOutput,
  } = {},
) {
  validateDirect("run_terminal", args);
  let {
    command,
    cwd = session?.cwd ?? automatic?.root ?? os.homedir(),
    timeoutMs = 180000,
  } = args;
  command = command.replace(/\r\n?/g, "\n");
  signal?.throwIfAborted();
  if (typeof approve !== "function")
    throw new ToolError("Approval unavailable.");
  const directory = await fs.realpath(cwd).catch(() => null);
  if (!directory)
    throw new ToolError(
      "Invalid working directory. Choose an existing local directory.",
    );
  check(directory, 4096);
  if (/^[\\/]{2}/.test(directory) || !(await fs.stat(directory)).isDirectory())
    throw new ToolError("Invalid directory.");
  signal?.throwIfAborted();
  const key = JSON.stringify([
    process.platform === "win32" ? directory.toLowerCase() : directory,
    command,
  ]);
  if (completed?.has(key)) {
    const error =
      "Already completed here. No command ran. Use the previous result.";
    record?.finish("rejected", error);
    throw new ToolError(error);
  }
  completed?.clear();
  const recipe = !manual && (await automatic?.(command, directory));
  let permission = "automatic";
  signal?.throwIfAborted();
  if (!recipe) {
    permission = "approved";
    record?.phase("waiting", "waiting", directory);
    const accepted = await approve(
      {
        kind: "run",
        hand: true,
        step: {
          action: "run_terminal",
          effect: "run",
          logged: !!log,
          persistent: !!session,
        },
        words: directory + "\n" + command,
        signal: signal ?? new AbortController().signal,
      },
      {
        manual,
        automatic: () => {
          permission = "automatic";
        },
      },
    );
    if (accepted === false) {
      record?.finish("rejected");
      throw new Declined("Action cancelled");
    }
    if (accepted !== true) throw new ToolError("Approval unavailable.");
  }
  if ((await fs.realpath(cwd)) !== directory)
    throw new ToolError("Directory changed.");
  signal?.throwIfAborted();
  const options = {
    cwd: directory,
    windowsHide: true,
    timeout: timeoutMs,
    signal,
    env: terminalEnv(),
    maxBuffer: 8 * 1024 * 1024,
  };
  record?.phase("running", permission, directory);
  const result = recipe
    ? await recipe(options)
    : session
      ? await session.run(command, {
          ...options,
          onOutput: onOutput ?? record?.write,
        })
      : await new Promise((resolve, reject) => {
          const child = cp.exec(
            command,
            {
              ...options,
              ...(process.platform === "win32"
                ? {
                    shell: path.join(
                      process.env.SystemRoot,
                      "System32",
                      "cmd.exe",
                    ),
                  }
                : {}),
            },
            (err, stdout, stderr) => {
              if (signal?.aborted) return reject(signal.reason);
              resolve({
                stdout,
                stderr: stderr || (err ? "Command failed or timed out." : ""),
                exitCode: err
                  ? Number.isInteger(err.code)
                    ? err.code
                    : -1
                  : 0,
              });
            },
          );
          child?.stdin?.end();
        });
  signal?.throwIfAborted();
  if (result.exitCode === 0 && !result.error) completed?.add(key);
  const stdout = redact(result.stdout),
    stderr = redact(result.stderr);
  const response = {
    ...result,
    stdout: output(stdout),
    stderr: output(stderr),
  };
  if (log) {
    try {
      response.logPath = await log({
        command: redact(command),
        directory: redact(directory),
        exitCode: result.exitCode,
        stdout,
        stderr,
      });
    } catch {
      response.logError = "Log unavailable. Do not repeat the command.";
    }
  }
  return response;
}
module.exports = {
  Declined,
  fileTools,
  ToolError,
  redact,
  web_search,
  fetch_url,
  run_terminal,
  directTools,
  validateDirect,
};
