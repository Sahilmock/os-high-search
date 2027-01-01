const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { toolHistory } = require("../app/tool-history");
const { run_terminal } = require("../app/direct-tools");
const { TerminalSession } = require("../app/terminal-session");

test("a Python script delivers multiple lines through the persistent shell", async (t) => {
  const program = process.platform === "win32" ? "python" : "python3";
  const probe = require("node:child_process").spawnSync(
    program,
    ["--version"],
    { windowsHide: true },
  );
  if (probe.status !== 0) return t.skip("Python is unavailable");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const folder = await fs.mkdtemp(
    path.join(require("node:os").tmpdir(), "opensky-python-"),
  );
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  await fs.writeFile(
    path.join(folder, "sample.py"),
    "import time\nprint('alpha')\ntime.sleep(0.5)\nprint('beta')\n",
  );
  const session = new TerminalSession(controller.signal);
  const updates = [];
  const args = {
    command: program + " -I -u sample.py",
    cwd: folder,
    timeoutMs: 15000,
  };
  const record = toolHistory((batch) => updates.push(...batch))(
    "run_terminal",
    args,
    controller.signal,
  );
  const output = await run_terminal(args, {
    session,
    record,
    approve: async () => true,
  });
  assert.equal(output.exitCode, 0);
  assert.match(output.stdout, /alpha\r?\nbeta/);
  assert.ok(
    updates.some(
      (item) => item.stdout?.includes("alpha") && !item.stdout.includes("beta"),
    ),
  );
  record.finish("completed", output);
});

test("local records batch output, redact secrets, bound history and end on cancellation", async () => {
  const batches = [];
  const record = toolHistory((batch) => batches.push(batch));
  const controller = new AbortController();
  const pending = record(
    "run_terminal",
    { command: "echo --token sample-private" },
    controller.signal,
  );
  pending.phase("running", "approved", process.cwd());
  for (let i = 0; i < 1000; i++) pending.write("stdout", "row ".repeat(9));
  pending.write("stderr", "Authorization: Bearer sample-private\n");
  record("read_file", { password: "sample-private" }).finish("completed", {
    token: "sample-private",
  });
  await delay(80);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  assert.ok(batches[0][0].stdout.length <= 16384);
  controller.abort();
  pending.finish("completed");
  await delay(80);
  assert.equal(batches.at(-1)[0].status, "cancelled");
  assert.doesNotMatch(JSON.stringify(batches), /sample-private/);
});

test("a declined command stays visible and never enters the shell", async () => {
  const updates = [];
  const args = { command: "Get-Date", cwd: process.cwd() };
  const record = toolHistory((batch) => updates.push(...batch))(
    "run_terminal",
    args,
  );
  await assert.rejects(
    run_terminal(args, {
      record,
      approve: async () => {
        await delay(90);
        return false;
      },
      session: { run: () => assert.fail() },
    }),
    /cancelled/,
  );
  await delay(80);
  assert.deepEqual(
    updates.map((u) => u.status),
    ["waiting", "rejected"],
  );
});

test(
  "PowerShell streams both pipes before exit and reports a nonzero exit",
  { skip: process.platform !== "win32" },
  async (t) => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const session = new TerminalSession(controller.signal);
    const updates = [];
    const args = {
      command:
        "[Console]::WriteLine('first'); [Console]::Error.WriteLine('sample error'); Start-Sleep -Milliseconds 500; [Console]::WriteLine('second'); throw 'failed check'",
      cwd: process.cwd(),
      timeoutMs: 12000,
    };
    const record = toolHistory((batch) => updates.push(...batch))(
      "run_terminal",
      args,
      controller.signal,
    );
    const output = await run_terminal(args, {
      session,
      record,
      approve: async () => true,
    });
    record.finish("failed", output);
    await delay(80);
    assert.ok(
      updates.some(
        (u) =>
          u.status === "running" &&
          u.stdout?.includes("first") &&
          u.stderr?.includes("sample error") &&
          !u.stdout.includes("second"),
      ),
    );
    const last = updates.at(-1);
    assert.equal(last.exitCode, 1);
    assert.match(last.stderr, /failed check/);
    assert.match(last.stdout, /second/);
    assert.doesNotMatch(JSON.stringify(updates), /OSKY_/);
  },
);
