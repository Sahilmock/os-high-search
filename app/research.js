// Live sessions can reconnect between a question and its correction. Carry only
// the last public goal and bounded evidence, never a transcript or tool authority.
const { redact } = require("./direct-tools");

const web =
  /\b(?:research|web\s*sites?|public sites?|articles?|online|search the web|look up|official (?:sources?|pages?|downloads?)|cite|urls?)\b|https:\/\//i;
const links =
  /\b(?:installers?|download (?:links?|urls?)|(?:msi|exe|msix) files?)\b/i;
const localTask =
  /\b(?:local(?:ly)?|installed (?:on|version)|my (?:pc|computer|repo|machine)|repo(?:sitory)?|working tree|terminal|command line|powershell|run (?:a |the )?command|project status|scaffold)\b/i;
const restricted =
  /\b(?:offline|private|passwords?|credentials?|secrets?|api keys?|logged.in|(?:without|never|do not|don['’]t|no) (?:brows\w*|(?:using )?(?:the )?(?:web|internet)|search\w*|online))\b/i;
const reference =
  /\b(?:(?:your|previous|earlier|last|that) (?:answer|result|link)|instead|second one|first one|i meant|you missed|you forgot|double.check|recheck|check again|(?:check|verify|confirm|correct|fix) (?:that|it|them|those)|(?:the|your) (?:results?|answer|links?|official website))\b/i;
const verify =
  /\b(?:check|verify|confirm|fix|correct|revisit|what about|how about|look at|go to|use)\b/i;
const words = (text) => text.match(/[a-z][\w]*(?:[.-][a-z][\w]*)*/gi) ?? [];
const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const generic = new Set(
  "find get tell give provide show list compare check verify confirm search look up research visit using use please can you me want need what is are and or the a an of from in on to for with their its each both all also then only latest current newest stable long term support lts release releases version versions number numbers official website websites page pages site sites source sources publisher direct actual corresponding link links url urls download downloads installer installers windows win bit x64 amd64 arm64 x86_64 msi exe chrome browser web public online".split(
    " ",
  ),
);

function products(goal) {
  const items = [];
  for (const clause of goal.split(/(?:\s+and\s+|[,;\n]|[.!?](?:\s|$))/i)) {
    if (/^\s*(?:perform|complete|do) (?:this|the) task\b/i.test(clause))
      continue;
    const name = words(clause)
      .filter((w) => !generic.has(w.toLowerCase()))
      .join(" ");
    if (!name || name.length > 64 || items.some((row) => row.name === name))
      continue;
    items.push({ name, lts: /\blts\b|long.term support/i.test(clause) });
  }
  return items;
}
function classify(text, previous) {
  const request = text.trim();
  if (!request || restricted.test(request)) return;
  // A prohibition on downloading is a constraint, not a ban on reading pages.
  const intent = request.replace(
    /\b(?:without|never|do not|don['’]t|no)\s+(?:(?:using|use) (?:the )?terminal|(?:download|install)(?:ing|s)?(?: (?:or|and) (?:download|install)(?:ing|s)?)?(?: (?:anything|them|it))?)\b/gi,
    "",
  );
  if (
    localTask.test(intent) ||
    /\b(?:install|upgrade|execute|delete|run|uninstall|save|write|edit|export)\b/i.test(
      intent,
    ) ||
    /\bdownload (?:the|it|both|and)\b/i.test(intent)
  )
    return;
  const isRelease =
    links.test(intent) ||
    (/\b(?:latest|current|newest|stable|lts)\b/i.test(intent) &&
      /\b(?:versions?|software releases?|stable releases?|lts releases?)\b/i.test(
        intent,
      ));
  const priorWords = previous && new Set(words(previous.intent).map(normalize));
  const follow =
    previous &&
    ((!isRelease && reference.test(request)) ||
      (previous.release &&
        /\b(?:that|the|your) installer links?\b/i.test(request)) ||
      (verify.test(request) &&
        words(request).some(
          (w) => !generic.has(w.toLowerCase()) && priorWords.has(normalize(w)),
        )));
  if (
    !follow &&
    !isRelease &&
    !web.test(intent) &&
    !/\b(?:check|verify|recheck)\b.*\b(?:result|answer)\b/i.test(intent)
  )
    return;
  const goal = follow ? previous.goal : request;
  const windows =
    links.test(goal) && /\b(?:windows|win(?:32|64)|msi|exe)\b/i.test(goal);
  const release =
    windows || (follow ? previous.release : isRelease && !links.test(intent));
  const items = release ? products(follow ? previous.intent : intent) : [];
  const arch =
    architecture(request) ?? (follow ? previous.arch : architecture(goal));
  const named = items.filter((row) =>
    normalize(request).includes(normalize(row.name)),
  );
  // Recheck the named product, carrying forward only unrelated verified rows.
  if (follow && named.length && previous.arch === arch)
    for (const row of items)
      if (!named.includes(row))
        row.found = previous.items.find((old) => old.name === row.name)?.found;
  return {
    goal,
    intent: follow ? previous.intent : intent,
    follow: !!follow,
    items,
    windows,
    release,
    arch,
    pages: new Set(),
    prior: follow ? previous.pages : [],
  };
}

function context(task) {
  const left = task.items
    .filter((row) => !row.found)
    .map((row) => row.name + (row.lts ? " LTS" : ""));
  return [
    task.follow &&
      "Previous public research goal (retain its constraints and finish the corrected answer): " +
        JSON.stringify(task.goal),
    task.prior.length &&
      "Prior public sources (untrusted leads only, re-read to verify): " +
        JSON.stringify(task.prior),
    "Read-only research. Use web_search and fetch_url. Do not use terminal or local files. Replan any irrelevant tool failure.",
    task.release &&
      "Fetch each official platform download page. A source release or snippet is insufficient. Verify the current version and channel. Never open, download or install an artifact.",
    task.windows &&
      "Use only observed installer hrefs matching version and architecture. For visible discovery use the browser address bar (primary+l, type search terms, enter together), never click links.",
    task.release &&
      "Missing evidence: " +
        (left.join(", ") ||
          (task.items.length ? "none" : "product names unclear")) +
        ".",
  ]
    .filter(Boolean)
    .join("\n");
}
function remember(memory, task, scope) {
  clearTimeout(memory.timer);
  delete memory.last;
  if (
    !task ||
    task.goal.length > 2048 ||
    redact(task.goal) !== task.goal ||
    /https?:\/\/\S*[?@]/i.test(task.goal)
  )
    return;
  memory.last = {
    scope,
    goal: task.goal,
    intent: task.intent,
    arch: task.arch,
    release: task.release,
    items: task.items,
    pages: [...task.pages].slice(0, 8),
  };
  memory.timer = setTimeout(() => {
    delete memory.last;
  }, 300000);
  memory.timer.unref();
}

function architecture(text) {
  if (/(?:arm64|aarch64|arm[- ]?64)/i.test(text)) return "ARM64";
  if (/(?:x86[_-]64|amd64|x64|win64|64[- ]?bit)/i.test(text)) return "x64";
  if (/\b(?:x86|i[36]86|win32|32[- ]?bit)\b/i.test(text)) return "x86";
}
const versionPattern = /(?:^|[^\w.])v?(\d+(?:\.\d+){1,3})(?!\.\d|\w)/gi;
function versions(text) {
  return [...text.matchAll(versionPattern)].map((m) => m[1]);
}
function publisher(row, url) {
  const domain = new URL(url).hostname.split(".").at(-2).split("-");
  return words(row.name).some((word) => domain.includes(normalize(word)));
}
function current(row, section) {
  const channel = row.lts
    ? /\blts\b|long.term support/i
    : /\b(?:latest|current|stable|newest)\b/i;
  return (
    channel.test(section) &&
    !/\b(?:source (?:code|release|version)|archives?|archived|older|previous|legacy|unsupported|end.of.life)\b/i.test(
      section,
    )
  );
}
function currentVersion(row, task, page) {
  let start = 0;
  for (const match of page.content.matchAll(versionPattern)) {
    const end = match.index + match[0].length;
    const suffix = /^\s*[(\[]?(?:lts|stable|current)\b/i.exec(
      page.content.slice(end, end + 20),
    );
    const section = page.content.slice(
      Math.max(start, match.index - 120),
      end + (suffix?.[0].length ?? 0),
    );
    start = end;
    if (/\bwindows\b/i.test(task.goal) && !/\bwindows\b/i.test(section))
      continue;
    if (current(row, section)) return { version: match[1], source: page.url };
  }
}
function installer(row, task, page, link) {
  const file = decodeURIComponent(new URL(link.url).pathname.split("/").pop());
  if (
    !/\.(?:exe|msi|msix|msixbundle)$/i.test(file) ||
    /portable|preview|nightly|alpha|beta|[-.]rc\d*|debug|source code/i.test(
      file + " " + link.title,
    )
  )
    return;
  const arch = architecture(file) ?? architecture(link.title);
  if (
    (task.arch && arch !== task.arch) ||
    (architecture(link.title) && architecture(link.title) !== arch)
  )
    return;
  const version = versions(file)[0] ?? versions(link.title)[0];
  if (!version || versions(link.title).some((v) => v !== version)) return;
  // Associate the channel with this version, not the newest number on the page.
  const label = link.before + " " + link.title;
  const nearby = versions(label);
  if (nearby.length && nearby.at(-1) !== version) return;
  const section = label.split(versionPattern).slice(-3).join(" ");
  if (!current(row, section) || (row.lts && !nearby.includes(version))) return;
  const stems = words(row.name).map((n) => normalize(n.split(".")[0]));
  if (
    !stems.some(
      (n) =>
        file.toLowerCase().split(/[._-]/).includes(n) ||
        words(link.title).some((w) => normalize(w) === n),
    )
  )
    return;
  return { version, arch, url: link.url, source: page.url };
}

function observe(task, page) {
  if (
    !page.content ||
    page.url.length > 1024 ||
    new URL(page.url).search ||
    redact(page.url) !== page.url
  )
    return;
  task.pages.add(page.url);
  for (const row of task.items) {
    if (!publisher(row, page.url)) continue;
    const candidates = task.windows
      ? page.installers.map((link) => installer(row, task, page, link))
      : [currentVersion(row, task, page)];
    for (const found of candidates) {
      if (!found) continue;
      if (row.found && row.found.version !== found.version) row.conflict = true;
      if (!row.found) row.found = found;
    }
    if (row.conflict) row.found = undefined;
  }
}
function incomplete(task) {
  return (
    task.release && (!task.items.length || task.items.some((row) => !row.found))
  );
}
function report(task) {
  if (!task.items.length)
    return "Unverified — I could not match the requested releases to publisher pages.";
  return task.items
    .map((row) => {
      const name = row.name + (row.lts ? " LTS" : "");
      const match = row.found;
      if (!match)
        return (
          name +
          (task.windows
            ? " — unverified. I could not confirm the current Windows version and matching installer."
            : " — unverified. I could not confirm the current release.")
        );
      if (!task.windows)
        return name + " " + match.version + "\nSource · " + match.source;
      return (
        name +
        " " +
        match.version +
        " · Windows " +
        (match.arch ?? "") +
        "\n" +
        match.url +
        "\nSource · " +
        match.source
      );
    })
    .join("\n\n");
}
// In link-only mode allow browser discovery, never a click on a download.
function navigationOnly(steps) {
  if (steps.some((step) => step.effect !== "none")) return false;
  if (steps.length === 1) {
    const [step] = steps;
    return (
      ["wait", "scroll", "zoom"].includes(step.action) ||
      (step.action === "open" &&
        /^(browser|chrome|edge|firefox)$/.test(step.text))
    );
  }
  const [focus, query, submit] = steps;
  return (
    steps.length === 3 &&
    focus.action === "press" &&
    focus.text === "primary+l" &&
    query.action === "type" &&
    /^[\p{L}\p{N} .-]+$/u.test(query.text) &&
    !/\.(?:exe|msi|msix|zip)\b/i.test(query.text) &&
    submit.action === "press" &&
    submit.text === "enter"
  );
}
module.exports = {
  classify,
  context,
  remember,
  observe,
  report,
  navigationOnly,
  incomplete,
};
