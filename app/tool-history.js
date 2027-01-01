const { redact } = require("./direct-tools");

const limit = 16384;
let sequence = 0;
function bounded(text) {
  return text.length > limit ? "…\n" + text.slice(2 - limit) : text;
}

function describe(value) {
  if (typeof value === "string") return bounded(redact(value));
  try {
    return bounded(
      JSON.stringify(
        value,
        (key, item) => {
          if (
            /password|secret|token|api[_-]?key|authorization|cookie/i.test(key)
          )
            return "[redacted]";
          if (item?.action === "type" && typeof item.text === "string")
            return { ...item, text: "[redacted]" };
          return typeof item === "string" ? redact(item) : item;
        },
        2,
      ) ?? "",
    );
  } catch {
    return "";
  }
}

// Only sanitized snapshots cross the one-way bar channel. Never hold a
// reference to a provider response, shell environment or an approval object.
function toolHistory(send) {
  const pending = new Map();
  let timer;
  function flush() {
    timer = undefined;
    const batch = Array.from(pending.values());
    pending.clear();
    send(batch);
  }
  return function record(name, args, signal) {
    const terminal = name === "run_terminal";
    const entry = {
      id: ++sequence,
      name: describe(name ?? "unknown").slice(0, 80),
      input: describe(
        terminal && typeof args?.command === "string"
          ? args.command.replace(/\r\n?/g, "\n")
          : args,
      ),
      directory: terminal ? describe(args?.cwd) : "",
      status: terminal ? "checking" : "running",
      started: Date.now(),
    };
    let ended = false;
    function queue() {
      if (ended) return;
      pending.set(entry.id, { ...entry });
      timer ??= setTimeout(flush, 50);
    }
    const cancel = () => finish("cancelled");
    function finish(status, output) {
      if (ended) return;
      entry.status = status;
      if (entry.permission === "waiting") entry.permission = undefined;
      entry.duration = Date.now() - entry.started;
      if (terminal && typeof output === "object" && output) {
        if (Number.isInteger(output.exitCode)) entry.exitCode = output.exitCode;
        entry.result = describe(output.error || output.logError);
        for (const key of ["stdout", "stderr"])
          if (
            output[key] &&
            (!entry[key] || !output[key].includes("bytes omitted"))
          )
            entry[key] = describe(output[key]);
      } else entry.result = describe(output);
      queue();
      ended = true;
      signal?.removeEventListener("abort", cancel);
    }
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    queue();
    return {
      finish,
      phase(status, permission, directory) {
        entry.status = status;
        entry.permission = permission;
        if (directory) entry.directory = describe(directory);
        if (status === "running") entry.started = Date.now();
        queue();
      },
      write(key, text) {
        if (ended || !text) return;
        entry[key] = bounded((entry[key] || "") + redact(text));
        queue();
      },
    };
  };
}
module.exports = { toolHistory };
