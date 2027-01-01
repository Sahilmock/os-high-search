const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const {
  web_search,
  fetch_url,
  run_terminal,
  validateDirect,
} = require("../app/commands");
const { question } = require("../app/controls/question");
const blocked = { error: "search_blocked_or_empty", results: [] };
test("the DNS-checking transport sends the form and decodes escaped redirect parameters once", async (t) => {
  const { EventEmitter } = require("node:events"),
    { Readable } = require("node:stream");
  const url = "https://one.test/story?name=a%20b&part=2";
  let sent;
  t.mock.method(require("node:https"), "request", (origin, opts) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = (body) => {
      sent = { origin, opts, body };
      const html =
        '<a class="result__a" href="//duckduckgo.com/l/?x=1&amp;uddg=' +
        encodeURIComponent(url) +
        '&amp;rut=0">Example</a>';
      queueMicrotask(() =>
        req.emit(
          "response",
          Object.assign(Readable.from([Buffer.from(html)]), {
            statusCode: 200,
            rawHeaders: ["Content-Type", "text/html"],
            statusMessage: "OK",
          }),
        ),
      );
    };
    return req;
  });
  const query = "a & b";
  assert.deepEqual(await web_search({ query }, { env: {} }), {
    query,
    results: [{ title: "Example", url }],
  });
  assert.equal(sent.origin.hostname, "html.duckduckgo.com");
  assert.equal(sent.opts.path, "/html/");
  assert.equal(sent.opts.method, "POST");
  assert.equal(sent.body, "q=a+%26+b");
  assert.match(sent.opts.headers.accept, /text\/html/);
  assert.ok(sent.opts.headers["accept-language"]);
});
test("configured search isolates keys, prefers Tavily, and maps Serper organic results", async (t) => {
  const env = { TAVILY_API_KEY: "fake-t", SERPER_API_KEY: "fake-s" };
  const settings = require("../app/providers").takeProviderEnvironment(env);
  assert.deepEqual(env, {});
  const query = "sample",
    row = {
      title: "Story",
      url: "https://example.test/news",
      snippet: "Summary",
    };
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    const tavily = url === "https://api.tavily.com/search";
    const hit = { title: row.title, link: row.url, snippet: row.snippet };
    return Response.json(
      tavily
        ? { results: [{ ...row, content: row.snippet }] }
        : { organic: [hit] },
    );
  });
  for (const tavily of [true, false]) {
    assert.deepEqual(await web_search({ query }, { env: settings }), {
      query,
      results: [row],
    });
    const [url, init] = mock.mock.calls.at(-1).arguments;
    assert.equal(
      url,
      tavily
        ? "https://api.tavily.com/search"
        : "https://google.serper.dev/search",
    );
    assert.equal(init.redirect, "error");
    assert.equal(
      new Headers(init.headers).get(tavily ? "Authorization" : "X-API-KEY"),
      tavily ? "Bearer fake-t" : "fake-s",
    );
    assert.equal(JSON.parse(init.body)[tavily ? "query" : "q"], query);
    delete settings.TAVILY_API_KEY;
  }
  mock.mock.mockImplementation(
    async () => new Response("fake-s", { status: 403 }),
  );
  assert.deepEqual(await web_search({ query }, { env: settings }), blocked);
  assert.equal(mock.mock.callCount(), 3);
});
test("two empty searches log counts only", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("empty"));
  assert.deepEqual(
    await web_search({ query: "private sample" }, { env: {} }),
    blocked,
  );
  assert.deepEqual(
    warn.mock.calls.map((c) => c.arguments),
    Array(2).fill(["[opensky:web_search] status=200 len=5 results=0"]),
  );
});
test("empty HTML search tries Lite once, but a challenge stops search", async (t) => {
  const get = t.mock.method(
    globalThis,
    "fetch",
    async (url) =>
      new Response(
        url.includes("lite.duckduckgo")
          ? "<a class='result-link' href='https://news.test/story'>Story</a>"
          : "No results",
      ),
  );
  assert.deepEqual(
    (await web_search({ query: "sample news" }, { env: {} })).results,
    [{ title: "Story", url: "https://news.test/story" }],
  );
  assert.equal(get.mock.callCount(), 2);
  get.mock.mockImplementation(
    async () =>
      new Response('<form id="challenge-form">Please verify</form>', {
        status: 202,
      }),
  );
  assert.deepEqual(
    await web_search({ query: "example" }, { env: {} }),
    blocked,
  );
  assert.equal(get.mock.callCount(), 3);
});
test("publisher discovery returns safe same-site links without visiting them", async (t) => {
  const get = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        '<a href="/articles/item">Full story</a><a href="https://other.test/a">Ad</a><a href="/private?key=x">Private</a>',
      ),
  );
  const result = await fetch_url(
    { url: "https://one.test/news" },
    { discover: true },
  );
  assert.deepEqual(result.links, [
    { url: "https://one.test/articles/item", title: "Full story" },
  ]);
  assert.equal(get.mock.callCount(), 1);
});
test("public reads stop before bypassing a configured proxy", async (t) => {
  const { systemProxy } = require("../app/proxy");
  const proxy = systemProxy({
    resolve: async () => "PROXY proxy.test:8080",
    use: () => assert.fail(),
  });
  const transport = t.mock.method(
    globalThis,
    "fetch",
    proxy.fetch(() => assert.fail()),
  );
  await assert.rejects(fetch_url({ url: "https://one.test/" }), /cancelled/);
  assert.equal(transport.mock.callCount(), 1);
});
test("cancellation overrides a late Allow for multi-line commands and hidden separators stay blocked", async (t) => {
  const exec = t.mock.method(cp, "exec", () => assert.fail());
  const controller = new AbortController();
  const args = { command: "npm test\r\nother", cwd: process.cwd() };
  await assert.rejects(
    run_terminal(
      { ...args, command: "npm test\u2028other" },
      { approve: async () => true },
    ),
    /Invalid tool input/,
  );
  await assert.rejects(
    run_terminal(args, {
      signal: controller.signal,
      approve: async ({ words }) => {
        assert.ok(words.endsWith("\nnpm test\nother"));
        controller.abort();
        return true;
      },
    }),
    /abort/i,
  );
  assert.equal(exec.mock.callCount(), 0);
});
test("Node fetch uses the address-checked transport and rejects private DNS", async (t) => {
  const { EventEmitter } = require("node:events"),
    { Readable } = require("node:stream");
  t.mock.method(require("node:dns"), "lookup", (_host, _options, cb) =>
    cb(null, "192.168.1.7"),
  );
  let lookup;
  t.mock.method(require("node:https"), "request", (origin, opts) => {
    assert.equal(origin.hostname, "one.test");
    assert.equal(opts.path, "/news?a=b");
    lookup = opts.lookup;
    const req = new EventEmitter();
    req.end = () =>
      queueMicrotask(() =>
        req.emit(
          "response",
          Object.assign(Readable.from([Buffer.from("<b>Article</b>")]), {
            statusCode: 200,
            rawHeaders: ["Content-Type", "text/html"],
            statusMessage: "OK",
          }),
        ),
      );
    req.destroy = () => {};
    return req;
  });
  const url = "https://one.test/news?a=b";
  assert.deepEqual(await fetch_url({ url }), { url, content: "Article" });
  await assert.rejects(
    require("node:util").promisify(lookup)("one.test", {}),
    /Public address/,
  );
});

test("search decodes result links, removes markup and limits distinct public results", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "POST");
    assert.equal(new URLSearchParams(init.body).get("q"), "a & b");
    assert.match(new Headers(init.headers).get("user-agent"), /Mozilla/);
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(`<script><a class="result__a" href="https://ignored.test">trap</a></script>
<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fone.test%2Fitem" class="result__a"><b>One</b> &amp; two</a>
<a class="result__a" href="https://one.test/item">duplicate</a>
<a class="result__a" href="https://127.0.0.1/">local</a>
<a class="result__a" href="https://two.test/">Two</a>`);
  });
  assert.deepEqual(
    await web_search({ query: "a & b", maxResults: 2 }, { env: {} }),
    {
      query: "a & b",
      results: [
        { title: "One & two", url: "https://one.test/item" },
        { title: "Two", url: "https://two.test/" },
      ],
    },
  );
});
test("fetch strips active content, caps text and checks redirects", async (t) => {
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        "<style>hide</style><script>skip</script><p>hello&nbsp;world</p> more",
      ),
  );
  assert.deepEqual(
    await fetch_url({ url: "https://one.test/", maxChars: 11 }),
    { url: "https://one.test/", content: "hello world" },
  );
  for (const url of [
    "http://localhost",
    "https://127.1",
    "https://[::1]",
    "https://user:pass@public.test",
    "file:///test",
  ])
    await assert.rejects(fetch_url({ url }));
  assert.equal(mock.mock.callCount(), 1);
  mock.mock.mockImplementation(async () =>
    Response.redirect("https://169.254.169.254/"),
  );
  await assert.rejects(fetch_url({ url: "https://one.test" }));
  assert.equal(mock.mock.callCount(), 2);
});
test("only terminal commands accept tabs and line breaks", () => {
  const command = "Set-Content sample.txt @'\nfirst\tsecond\n'@";
  validateDirect("run_terminal", { command });
  for (const invalid of [
    "",
    " \t\r\n",
    null,
    "x".repeat(4097),
    "a\0b",
    "a\x1bb",
    "a\u2028b",
    "a\u2029b",
    "a\u202eb",
  ]) {
    assert.throws(
      () => validateDirect("run_terminal", { command: invalid }),
      /Invalid tool input/,
    );
  }
  for (const [name, args] of [
    ["run_terminal", { command, cwd: process.cwd() + "\n" }],
    ["plan", { items: ["a\tb"] }],
    ["web_search", { query: "a\nb" }],
    ["fetch_url", { url: "https://example.test/\r" }],
    ["read_file", { path: "a\nb" }],
    ["edit_file", { path: "sample.json", before: "a", after: "b\nc" }],
  ])
    assert.throws(() => validateDirect(name, args), /Invalid tool input/);
});
test("terminal normalizes line endings before recipe, review, execution and logging", async () => {
  const commands = [];
  const expected = "Set-Content sample.txt @'\na\tb\n'@";
  await run_terminal(
    { command: "Set-Content sample.txt @'\r\na\tb\r'@", cwd: process.cwd() },
    {
      automatic(command) {
        commands.push(command);
      },
      approve({ words }) {
        commands.push(words.slice(words.indexOf("\n") + 1));
        return true;
      },
      session: {
        run(command) {
          commands.push(command);
          return { exitCode: 0 };
        },
      },
      log({ command }) {
        commands.push(command);
      },
    },
  );
  assert.deepEqual(commands, Array(4).fill(expected));
});
test("terminal reports unavailable review separately and logs redacted full output", async () => {
  const args = { command: "example", cwd: process.cwd(), timeoutMs: 600000 };
  const session = {
    run: async (_cmd, opts) => {
      assert.equal(opts.timeout, 600000);
      return {
        exitCode: 0,
        stdout: "password=synthetic " + "a".repeat(7500),
        stderr: "",
      };
    },
  };
  await assert.rejects(
    run_terminal(args, { session, approve: async () => undefined }),
    /Approval unavailable/,
  );
  let log;
  const result = await run_terminal(args, {
    session,
    approve: async () => true,
    log: async (entry) => {
      log = entry;
      return "sample.log";
    },
  });
  assert.equal(result.logPath, "sample.log");
  assert.doesNotMatch(log.stdout, /synthetic/);
  assert.ok(log.stdout.length > 7500);
  assert.match(result.stdout, /bytes omitted/);
  await assert.rejects(
    run_terminal(
      { ...args, timeoutMs: 600001 },
      { session, approve: async () => true },
    ),
  );
});
test("terminal needs manual review of the exact cwd and command and returns bounded output", async (t) => {
  const command = "npm test",
    cwd = process.cwd();
  const exec = t.mock.method(cp, "exec", (cmd, options, cb) => {
    assert.equal(cmd, command);
    assert.equal(options.cwd, cwd);
    assert.equal(options.timeout, 180000);
    assert.equal(options.env.GEMINI_API_KEY, undefined);
    assert.equal(options.maxBuffer, 8 * 1024 * 1024);
    cb({ code: 2 }, "start" + "x".repeat(8000) + "last build error", "failure");
  });
  await assert.rejects(run_terminal({ command, cwd }));
  await assert.rejects(
    run_terminal({ command, cwd }, { approve: async () => false }),
  );
  assert.equal(exec.mock.callCount(), 0);
  const result = await run_terminal(
    { command, cwd },
    {
      approve: async (p) => {
        assert.equal(p.kind, "run");
        assert.equal(p.hand, true);
        const q = question(p, (s) => s, { voice: true });
        assert.equal(q.spoken, false);
        assert.ok(q.details.includes(command) && q.details.includes(cwd));
        return true;
      },
    },
  );
  assert.equal(result.exitCode, 2);
  assert.ok(result.stdout.length <= 6000);
  assert.match(result.stdout, /^start.*bytes omitted.*last build error$/s);
  assert.equal(result.stderr, "failure");
  assert.equal(exec.mock.callCount(), 1);
});
