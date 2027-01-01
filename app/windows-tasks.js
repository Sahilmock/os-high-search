// Only direct bar submissions and final local transcripts call this module.
// These operations are deliberately absent from the model and workflow tools.
const fs = require("node:fs");
const path = require("node:path");
const { withoutCommandPrefix } = require("./commands");
const { visible } = require("./controls/question");
const invalid = { kind: "invalid" };
const roots = "(desktop|downloads|documents|pictures)";
const location = " (?:on|in|from) (?:my |the )?" + roots;
const filePattern = new RegExp(
  "^move (?:the file )?(.+\\.[a-z0-9]{1,10})" +
    location +
    " (?:into|to) (?:the )?(?:folder )?(.+)$",
  "i",
);
const folderPattern = new RegExp(
  "^(?:make|create) (?:a |an )?(?:new )?folder (?:called |named )?(.+?)(?:" +
    location +
    ")?$",
  "i",
);
const folderFirst = new RegExp(
  "^(?:make|create) (?:a )?(?:new )?folder" +
    location +
    " (?:called|named) (.+)$",
  "i",
);
const organizePattern = new RegExp(
  "^(?:put|move|organize|sort) (?:all )?(?:my |the )?(screenshots?|screen shots?|pdfs|images|photos)(?:" +
    location +
    ")?(?: (?:into|in|to) (?:a |the )?(?:new )?(?:folder(?: called| named)? )?(.+))?$",
  "i",
);
const safeName = (name) =>
  typeof name === "string" &&
  /^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,63}$/u.test(name) &&
  !/[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name) &&
  !/\b(?:and|then|after|before|except|but|from|in|on|with|into|under|inside|to)\b/i.test(
    name,
  );

function parseTask(input) {
  const line = withoutCommandPrefix(input.trim())
    .replace(/[.!?]$/, "")
    .replace(/,? please$/i, "");
  const mode =
    /^(?:(?:turn|switch) on (?:the )?(?:windows )?|(?:set|switch|change) (?:windows |my pc |the theme |my theme |windows theme )?to |enable )(dark|light) (?:mode|theme)(?: (?:on|in) windows)?$/i.exec(
      line,
    ) ??
    /^(?:set|change) (?:my |the |windows )?theme to (dark|light)$/i.exec(line);
  if (mode)
    return { kind: "theme", light: Number(mode[1].toLowerCase() === "light") };
  if (/^turn off (?:the )?dark mode$/i.test(line))
    return { kind: "theme", light: 1 };
  const named = filePattern.exec(line);
  if (named) {
    if (
      !safeName(named[1]) ||
      !safeName(named[3]) ||
      /^(?:(?:my|the) )?(?:desktop|downloads|pictures|documents)$/i.test(
        named[3],
      )
    )
      return invalid;
    return {
      kind: "organize",
      file: named[1],
      root: named[2].toLowerCase(),
      name: named[3],
    };
  }
  const combined =
    /^(?:make|create) a (?:new )?folder (?:of|for|called|named) (?:my )?screen ?shots? and (?:put|move) (?:my )?(screen ?shots?|them) (?:there|in there|in it|into it)$/i.exec(
      line,
    );
  const organize = organizePattern.exec(line);
  if (combined || organize) {
    // "Put screenshots in Downloads" names a destination, not a source.
    if (organize?.[2] && !organize[3] && /^(put|move) /i.test(line))
      return invalid;
    const type = (combined?.[1] ?? organize[1]).toLowerCase().replace(" ", "");
    const screenshots = type.startsWith("screenshot") || type === "them";
    const target = organize?.[3];
    const name =
      !target || /^folder$/i.test(target)
        ? screenshots
          ? "Screenshots"
          : type === "pdfs"
            ? "PDFs"
            : "Images"
        : target;
    if (
      !safeName(name) ||
      /^(?:(?:my|the) )?(?:desktop|downloads|pictures|documents|there|here|folder called|folder named|my folder)$/i.test(
        name,
      )
    )
      return invalid;
    return {
      kind: "organize",
      root: organize?.[2]?.toLowerCase() ?? "desktop",
      name,
      category: screenshots
        ? "screenshots"
        : type === "pdfs"
          ? "pdfs"
          : "images",
      single: type === "screenshot",
    };
  }
  const place = folderFirst.exec(line);
  const folder = folderPattern.exec(line);
  if (place || folder) {
    const name = place?.[2] ?? folder[1];
    if (!safeName(name) || /^(?:of|for|called|named|in|on|at)\b/i.test(name))
      return invalid;
    return {
      kind: "folder",
      name,
      root: (place?.[1] ?? folder[2])?.toLowerCase() ?? "desktop",
    };
  }
}

// No commands or shell interpolation. No replace or cross-volume copy flag.
function windowsSystem() {
  const ffi = require("koffi");
  const kernel = ffi.load("kernel32.dll"),
    registry = ffi.load("advapi32.dll");
  const move = kernel.func(
    "int MoveFileExW(const char16_t *, const char16_t *, uint32_t)",
  );
  const get = registry.func(
    "int RegGetValueW(intptr_t,const char16_t *,const char16_t *,uint32_t,void *,void *,void *)",
  );
  const set = registry.func(
    "int RegSetKeyValueW(intptr_t,const char16_t *,const char16_t *,uint32_t,void *,uint32_t)",
  );
  const remove = registry.func(
    "int RegDeleteKeyValueW(intptr_t,const char16_t *,const char16_t *)",
  );
  const broadcast = ffi
    .load("user32.dll")
    .func(
      "intptr_t SendMessageTimeoutW(uintptr_t,uint32_t,uintptr_t,const char16_t *,uint32_t,uint32_t,void *)",
    );
  const user = -2147483647; // HKEY_CURRENT_USER
  const key =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
  const names = ["AppsUseLightTheme", "SystemUsesLightTheme"];
  const parameters = ffi
    .load("user32.dll")
    .func("int SystemParametersInfoW(uint32_t,uint32_t,void *,uint32_t)");
  const read = (root, subkey, name) => {
    const data = Buffer.alloc(4),
      size = Buffer.alloc(4);
    size.writeUInt32LE(4);
    const code = get(root, subkey, name, 16, null, data, size);
    if (code === 2) return null;
    if (code || size.readUInt32LE() !== 4 || data.readUInt32LE() > 1)
      throw Error();
    return data.readUInt32LE();
  };
  return {
    available() {
      const contrast = Buffer.alloc(16);
      contrast.writeUInt32LE(16);
      if (!parameters(0x42, 16, contrast, 0) || contrast.readUInt32LE(4) & 1)
        return false;
      for (const root of [user, -2147483646]) {
        const policies =
          "Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\";
        if (
          read(root, policies + "Explorer", "NoThemesTab") ||
          read(root, policies + "System", "NoColorChoice") ||
          read(root, policies + "System", "NoDispAppearancePage")
        )
          return false;
      }
      return true;
    },
    read: (i) => read(user, key, names[i]),
    write(i, value) {
      const data = Buffer.alloc(4);
      if (value !== null) data.writeUInt32LE(value);
      if (
        value === null
          ? remove(user, key, names[i])
          : set(user, key, names[i], 4, data, 4)
      )
        throw Error();
    },
    notify() {
      // Do not block Stop while another application handles WM_SETTINGCHANGE.
      broadcast.async(
        0xffff,
        0x1a,
        0,
        "ImmersiveColorSet",
        2,
        150,
        null,
        () => {},
      );
    },
    move(from, to) {
      if (!move(from, to, 0)) throw Error();
    },
  };
}

function snapshot(file, directory = false) {
  const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  if (directory ? !s.isDirectory() : !s.isFile()) throw Error();
  if (
    !s.ino ||
    fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase()
  )
    throw Error();
  return [
    s.dev,
    s.ino,
    s.birthtimeNs,
    ...(directory ? [] : [s.size, s.mtimeNs]),
  ].join("/");
}
const matches = (name, category) => {
  if (category === "pdfs") return /\.pdf$/i.test(name);
  if (!/\.(?:png|jpe?g|webp|bmp)$/i.test(name)) return false;
  return category === "images" || /^screen ?shot(?:[ _(-]|\.)/i.test(name);
};

async function runTask(task, { folder, approve, signal, tr, system, failed }) {
  let moved = 0,
    created = false;
  const report = (message) =>
    [
      created && tr("Folder created."),
      moved && tr("Files moved: {count}", { count: moved }),
      message,
    ]
      .filter(Boolean)
      .join(" ");
  const check = (condition) => {
    signal.throwIfAborted();
    if (!condition) throw Error();
  };
  const ask = async (title, details) => {
    signal.throwIfAborted();
    const accepted = await approve({
      signal,
      step: { action: "windows_task" },
      kind: "windows_task",
      hand: true,
      localReview: { title, details },
    });
    signal.throwIfAborted();
    return accepted === true;
  };
  const cancelled = () => report(tr("Cancelled."));
  try {
    signal.throwIfAborted();
    if (task?.kind === "theme") {
      system ??= windowsSystem();
      check(system.available());
      const { light } = task;
      check(light === 0 || light === 1);
      const before = [system.read(0), system.read(1)];
      const done = tr(
        light ? "Windows light mode is on." : "Windows dark mode is on.",
      );
      if (before.every((v) => v === light)) return done;
      if (
        !(await ask(
          tr(light ? "Turn on light mode?" : "Turn on dark mode?"),
          tr("Change Windows and app colors for this account."),
        ))
      )
        return cancelled();
      check(system.available() && before.every((v, i) => system.read(i) === v));
      const changed = [];
      try {
        for (const i of [0, 1]) {
          if (before[i] === light) continue;
          check(system.read(i) === before[i]);
          system.write(i, light);
          changed.push(i);
        }
        check(system.read(0) === light && system.read(1) === light);
      } catch {
        for (const i of changed.reverse()) {
          try {
            if (system.read(i) === light) system.write(i, before[i]);
          } catch {}
        }
        throw Error();
      }
      system.notify();
      return done;
    }
    if (
      !task ||
      !["folder", "organize"].includes(task.kind) ||
      !safeName(task.name) ||
      !["desktop", "downloads", "documents", "pictures"].includes(task.root)
    )
      return tr(
        "Try “create folder Receipts in Documents” or “organize screenshots on Desktop”.",
      );
    const root = folder(task.root);
    check(path.isAbsolute(root) && !root.startsWith("\\\\"));
    const target = path.join(root, task.name);
    const parent = snapshot(root, true);
    check(parent);
    let dest = snapshot(target, true);
    const stable = () =>
      check(snapshot(root, true) === parent && snapshot(target, true) === dest);
    const files = [];
    if (task.kind === "organize") {
      check(
        task.file
          ? safeName(task.file)
          : ["pdfs", "images", "screenshots"].includes(task.category),
      );
      const names = (await fs.promises.readdir(root))
        .filter((name) =>
          task.file
            ? name.toLowerCase() === task.file.toLowerCase()
            : matches(name, task.category),
        )
        .sort();
      stable();
      if (!names.length)
        return tr("No matching files in {folder}.", { folder: visible(root) });
      if (task.file) check(names.length === 1);
      if (task.single && names.length !== 1)
        return tr(
          "I found several screenshots. Say “organize screenshots” to review them one at a time.",
        );
      if (names.length > 100)
        return tr("More than 100 files match. Choose a smaller source folder.");
      for (const name of names) {
        check(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[. ]$/u.test(name));
        const from = path.join(root, name),
          to = path.join(target, name);
        const id = snapshot(from);
        check(id);
        if (snapshot(to))
          return tr("A file already exists at {path}. Nothing moved.", {
            path: visible(to),
          });
        files.push({ from, to, id });
      }
      check(
        new Set(files.map((file) => file.to.toLowerCase())).size ===
          files.length,
      );
      system ??= windowsSystem();
    } else if (dest)
      return tr("Folder already exists at {path}.", { path: visible(target) });
    if (!dest) {
      if (!(await ask(tr("Create this folder?"), visible(target))))
        return cancelled();
      stable();
      for (const file of files) check(snapshot(file.from) === file.id);
      fs.mkdirSync(target);
      created = true;
      dest = snapshot(target, true);
      check(dest);
    }
    for (const { from, to, id } of files) {
      const verify = () => {
        stable();
        check(snapshot(from) === id && !snapshot(to));
      };
      verify();
      if (
        !(await ask(
          tr("Move this file?"),
          visible(from) + "\n→ " + visible(to),
        ))
      )
        return cancelled();
      verify();
      system.move(from, to);
      check(!snapshot(from) && snapshot(to) === id);
      moved++;
    }
    return report(visible(target));
  } catch {
    if (signal.aborted) return cancelled();
    failed?.();
    return report(
      tr(
        task?.kind === "theme"
          ? "Couldn’t confirm the theme. Check Windows Settings → Personalization → Colors."
          : "Stopped. Check the files and folder permissions before trying again.",
      ),
    );
  }
}
module.exports = { parseTask, runTask, windowsSystem };
