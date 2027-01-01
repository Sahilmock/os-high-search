// Local execution data is plain text, never rendered as model markdown.
function toolPanel(root) {
  const entries = new Map();
  const title = h("summary");
  const rows = h(".tool-rows");
  const clear = h(
    "button.btn.sec.sm",
    {
      onclick() {
        for (const [id, row] of entries) {
          if (row.item.duration === undefined) continue;
          row.node.remove();
          entries.delete(id);
        }
        refreshTitle();
        fit();
      },
    },
    tr("Clear history"),
  );
  root.append(title, rows, clear);
  let timer;
  function refreshTitle() {
    root.hidden = !entries.size;
    const latest = Array.from(entries.values()).at(-1)?.item;
    title.textContent = [
      tr("Tool history"),
      entries.size,
      !root.open && latest && latest.name,
      !root.open && latest && label(latest.status),
    ]
      .filter(Boolean)
      .join(" · ");
    if (!entries.size) root.open = false;
  }
  function label(key) {
    return {
      checking: tr("Checking"),
      waiting: tr("Waiting for you"),
      approved: tr("Approved"),
      automatic: tr("Automatic"),
      running: tr("Running"),
      completed: tr("Completed"),
      failed: tr("Failed"),
      rejected: tr("Rejected"),
      cancelled: tr("Cancelled"),
    }[key];
  }
  function time(row) {
    const { duration, started, permission } = row.item;
    const ms = duration ?? Math.max(0, Date.now() - started);
    row.meta.textContent = [label(permission), (ms / 1000).toFixed(1) + " s"]
      .filter(Boolean)
      .join(" · ");
  }
  function render(row) {
    if (!root.open || !row.node.open) return;
    const { item } = row;
    if (!row.body) {
      row.meta = h(".tool-meta");
      row.text = h("pre", { tabindex: 0, dir: "ltr" });
      const copy = h(
        "button.btn.sec.sm",
        {
          async onclick() {
            try {
              await navigator.clipboard.writeText(row.text.textContent);
              copy.textContent = tr("Copied");
            } catch {
              copy.textContent = tr("Copy failed");
            }
            setTimeout(() => {
              copy.textContent = tr("Copy");
            }, 1500);
          },
        },
        tr("Copy"),
      );
      row.body = h(".tool-output", null, row.meta, row.text, copy);
      row.node.append(row.body);
    }
    time(row);
    const pre = row.text;
    const bottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 8;
    const left = pre.scrollLeft,
      top = pre.scrollTop;
    pre.textContent = [
      item.directory,
      item.input && "› " + item.input,
      item.stdout && "\nstdout\n" + item.stdout,
      item.stderr && "\nstderr\n" + item.stderr,
      item.result && "\n" + item.result,
    ]
      .filter(Boolean)
      .join("\n");
    pre.scrollLeft = left;
    pre.scrollTop = bottom ? pre.scrollHeight : top;
  }
  function tick() {
    clearTimeout(timer);
    if (!root.open) return;
    for (const row of entries.values()) {
      if (row.node.open && row.meta && row.item.duration === undefined) {
        time(row);
        timer = setTimeout(tick, 250);
        break;
      }
    }
  }
  root.ontoggle = () => {
    refreshTitle();
    for (const row of entries.values()) render(row);
    tick();
    fit();
  };
  return (batch) => {
    for (const item of batch) {
      let row = entries.get(item.id);
      if (!row) {
        const summary = h("summary");
        row = { node: h("details", null, summary), summary };
        row.node.ontoggle = () => {
          if (!row.node.open) {
            row.body?.remove();
            row.body = row.meta = row.text = null;
          } else render(row);
          tick();
        };
        if (item.name === "run_terminal") {
          for (const prior of entries.values()) prior.node.open = false;
          if (root.hidden || !root.open) root.open = true;
          row.node.open = true;
          root.scrollTop = 0;
        }
        rows.prepend(row.node);
        entries.set(item.id, row);
        if (entries.size > 64) {
          const first = entries.keys().next().value;
          entries.get(first).node.remove();
          entries.delete(first);
        }
      }
      row.item = item;
      row.summary.textContent = [
        item.name,
        label(item.status),
        Number.isInteger(item.exitCode) &&
          tr("Exit {code}", { code: item.exitCode }),
      ]
        .filter(Boolean)
        .join(" · ");
      row.node.dataset.status = item.status;
      render(row);
    }
    refreshTitle();
    tick();
    fit();
  };
}
