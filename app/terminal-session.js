const cp = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ToolError } = require("./direct-tools");

// Send one line at a time. Completion requires a fresh token on BOTH pipes,
// so buffered stderr cannot end up in the next command's result.
function script(command, marker, windows) {
  if (windows) {
    const code = Buffer.from(command, "utf8").toString("base64");
    return (
      [
        "$global:LASTEXITCODE=0; $ErrorActionPreference='Stop'",
        "try { . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
          code +
          "')))) | Out-Default; $oskyOk=$?; $oskyExit=$LASTEXITCODE; if (!$oskyOk -and !$oskyExit) { $oskyExit=1 } } catch { [Console]::Error.WriteLine($_.Exception.Message); $oskyExit=1 }",
        "[Console]::Out.WriteLine([Environment]::NewLine + '" +
          marker +
          ":' + $oskyExit + ':' + $pwd.ProviderPath)",
        "[Console]::Error.WriteLine([Environment]::NewLine + '" + marker + "')",
      ].join("; ") + "\r\n"
    );
  }
  const quoted = command.replaceAll("'", "'\\''");
  return (
    "eval '" +
    quoted +
    "' </dev/null; osky_exit=$?; printf '\\n" +
    marker +
    ':%s:%s\\n\' "$osky_exit" "$PWD"; printf \'\\n' +
    marker +
    "\\n' >&2\n"
  );
}

class TerminalSession {
  constructor(
    signal,
    {
      spawn = cp.spawn,
      windows = process.platform === "win32",
      login = false,
    } = {},
  ) {
    this.signal = signal;
    this.spawn = spawn;
    this.windows = windows;
    this.login = login;
    signal.addEventListener("abort", () => this.close(), { once: true });
  }
  close(reason = "Shell closed. Check the result before continuing.") {
    const child = this.child;
    this.child = null;
    this.cwd = undefined;
    child?.kill();
    this.active?.end(reason);
  }
  start(options) {
    const file = this.windows
      ? path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        )
      : process.platform === "darwin"
        ? "/bin/zsh"
        : "/bin/bash";
    const args = this.windows
      ? [
          "-NoLogo",
          "-NonInteractive",
          ...(this.login ? [] : ["-NoProfile"]),
          "-Command",
          "-",
        ]
      : this.login
        ? ["-l", "-s"]
        : process.platform === "darwin"
          ? ["-f", "-s"]
          : ["--noprofile", "--norc", "-s"];
    const child = (this.child = this.spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: "pipe",
    }));
    this.cwd = options.cwd;
    const fail = () => {
      if (this.child === child)
        this.close("Shell exited. Check the result before continuing.");
    };
    child.on("error", fail);
    child.on("close", fail);
    child.stdin.on("error", fail);
    for (const stream of ["stdout", "stderr"]) {
      child[stream].on("error", fail);
      child[stream].on("data", (chunk) => {
        if (child === this.child) this.active?.receive(stream, chunk);
      });
    }
    if (this.windows)
      child.stdin.write(
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\r\n",
      );
  }
  run(command, options) {
    this.signal.throwIfAborted();
    if (this.active)
      throw new ToolError("Shell busy. Send one command at a time.");
    if (this.child && options.cwd !== this.cwd) this.close();
    if (!this.child) this.start(options);
    const marker = "OSKY_" + randomUUID().replaceAll("-", "");
    const chunks = { stdout: [], stderr: [] },
      done = {},
      previous = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    const separator = Buffer.from(marker);
    let bytes = 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.close(
            "Command timed out. Shell reset. Check for remaining child processes.",
          ),
        options.timeout,
      );
      const end = (reason) => {
        clearTimeout(timer);
        this.active = null;
        if (this.signal.aborted) return reject(this.signal.reason);
        const data = (key) =>
          done[key] ?? Buffer.concat(chunks[key]).toString("utf8");
        resolve({
          stdout: data("stdout"),
          stderr: [data("stderr"), reason].filter(Boolean).join("\n"),
          exitCode: reason ? -1 : done.code,
          ...(this.cwd ? { cwd: this.cwd } : {}),
        });
      };
      this.active = {
        end,
        receive: (key, chunk) => {
          if (done[key] !== undefined) return;
          if (bytes + chunk.length > options.maxBuffer) {
            chunks[key].push(chunk.subarray(0, options.maxBuffer - bytes));
            return this.close("Output limit reached. Shell reset.");
          }
          bytes += chunk.length;
          chunks[key].push(chunk);
          // Only join the complete buffer when a marker line might be finished.
          const suffix = Buffer.concat([previous[key], chunk]).subarray(-8192);
          previous[key] = suffix;
          if (suffix.at(-1) !== 10 || !suffix.includes(separator)) return;
          const data = Buffer.concat(chunks[key]);
          const at = data.lastIndexOf(separator);
          if (at < 1 || data[at - 1] !== 10) return;
          const tail = data
            .subarray(at + separator.length)
            .toString()
            .replace(/\r?\n$/, "");
          if (key === "stdout") {
            const match = /^:(-?\d+):(.+)$/.exec(tail);
            if (!match) return;
            const cwd = match[2];
            if (
              !(this.windows ? path.win32 : path.posix).isAbsolute(cwd) ||
              /^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(cwd)
            )
              return this.close("Invalid shell directory. Shell reset.");
            done.code = Number(match[1]);
            done.cwd = cwd;
          } else if (tail) return;
          done[key] = data
            .subarray(0, at)
            .toString()
            .replace(/\r?\n$/, "");
          if (done.stdout !== undefined && done.stderr !== undefined) {
            this.cwd = done.cwd;
            end();
          }
        },
      };
      this.child.stdin.write(script(command, marker, this.windows));
    });
  }
}

async function writeLog(record, home = os.homedir()) {
  let dir = await fs.realpath(home);
  for (const folder of [".opensky", "logs"]) {
    dir = path.join(dir, folder);
    await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await fs.lstat(dir);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await fs.realpath(dir)) !== dir
    )
      throw Error("Safety check failed.");
  }
  const file = path.join(dir, Date.now() + "-" + randomUUID() + ".log");
  await fs.writeFile(
    file,
    [
      record.directory,
      record.command,
      "exit " + record.exitCode,
      record.stdout,
      record.stderr,
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
  return file;
}

// Project automation never evaluates a model-provided string as a shell command.
// Only the exact operations below can bypass an individual command review.
function projectMode(root, node) {
  if (
    !root ||
    !path.isAbsolute(root) ||
    /^[\\/]{2}/.test(root) ||
    path.parse(root).root === root
  )
    return;
  const recipe = async (command, cwd) => {
    if (cwd !== root || (await fs.realpath(root)) !== root) return;
    const ok = (stdout) => ({ stdout, stderr: "", exitCode: 0 });
    if (command === "pwd") return async () => ok(cwd);
    if (command === "ls")
      return async () =>
        ok(
          (await fs.readdir(cwd))
            .filter((n) => !n.startsWith("."))
            .sort()
            .join("\n"),
        );
    if (["cat README.md", "cat package.json"].includes(command)) {
      const target = path.join(cwd, command.slice(4));
      return async () => {
        const stat = await fs.lstat(target);
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > 1024 * 1024 ||
          (await fs.realpath(target)) !== target
        )
          throw Error("Safety check failed.");
        return ok(await fs.readFile(target, "utf8"));
      };
    }
    if (!node || !path.isAbsolute(node) || /^[\\/]{2}/.test(node)) return;
    const cli = path.join(
      path.dirname(node),
      process.platform === "win32" ? "node_modules" : "../lib/node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    const install = "npm install --ignore-scripts --no-audit --no-fund";
    if (!["node --version", "npm --version", install].includes(command)) return;
    if (
      command === install &&
      !(await fs.stat(path.join(root, "package.json")).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      return;
    const args =
      command === install
        ? [cli, "install", "--ignore-scripts", "--no-audit", "--no-fund"]
        : command === "npm --version"
          ? [cli, "--version"]
          : ["--version"];
    return (options) =>
      new Promise((resolve) => {
        const proc = cp.execFile(node, args, options, (err, stdout, stderr) =>
          resolve({
            stdout,
            stderr: stderr || (err ? "Project command failed." : ""),
            exitCode: err ? (Number.isInteger(err.code) ? err.code : -1) : 0,
          }),
        );
        proc.stdin?.end();
      });
  };
  recipe.root = root;
  return recipe;
}
// The operator chooses one existing, non-secret JSON file at startup. A
// model-supplied path never participates in constructing the target path.
function configFile(root, name) {
  if (
    !root ||
    !name ||
    !/^([a-z0-9][a-z0-9_.-]{0,90})\.json$/i.test(name) ||
    /secret|credential|token|auth|password|package(-lock)?\.json/i.test(name)
  )
    return;
  const target = path.join(root, name);
  let snapshot;
  const check = (condition) => {
    if (!condition) throw Error("Safety check failed.");
  };
  async function read() {
    const stat = await fs.lstat(target);
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.size <= 6000 &&
        (await fs.realpath(target)) === target,
    );
    const data = await fs.readFile(target);
    const text = data.toString("utf8");
    check(data.equals(Buffer.from(text)) && data.length <= 6000);
    JSON.parse(text);
    check(
      !/password|secret|token|api[_-]?key|private[_-]?key|bearer /i.test(text),
    );
    return text;
  }
  const access = async (action, args, signal) => {
    check(args.path === name);
    signal?.throwIfAborted();
    const original = await read();
    if (action === "read_file") {
      snapshot = original;
      return { content: original };
    }
    check(
      action === "edit_file" &&
        original === snapshot &&
        args.before &&
        typeof args.after === "string" &&
        original.split(args.before).length === 2,
    );
    snapshot = undefined;
    const updated = original.replace(args.before, () => args.after);
    JSON.parse(updated);
    check(
      updated !== original &&
        Buffer.byteLength(updated) <= 6000 &&
        !/password|secret|token|api[_-]?key|private[_-]?key|bearer /i.test(
          updated,
        ),
    );
    const backup = target + "." + randomUUID() + ".bak",
      temp = target + "." + randomUUID() + ".tmp";
    signal?.throwIfAborted();
    await fs.writeFile(backup, original, { flag: "wx", mode: 0o600 });
    await fs.writeFile(temp, updated, { flag: "wx", mode: 0o600 });
    try {
      check((await read()) === original);
      signal?.throwIfAborted();
      await fs.rename(temp, target);
    } finally {
      await fs.unlink(temp).catch(() => {});
    }
    check((await read()) === updated);
    return { backup, verified: true };
  };
  access.file = name;
  return access;
}
module.exports = { TerminalSession, writeLog, projectMode, configFile };
