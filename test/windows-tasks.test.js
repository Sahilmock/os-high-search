const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { parseTask, runTask, windowsSystem } = require("../app/windows-tasks");
const { question } = require("../app/controls/question");
const { translate } = require("../app/i18n");
const tr = (key, values) => translate("en", key, values);

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), "opensky-tasks-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...parts) => path.join(root, ...parts);
  const reviews = [],
    values = [1, 1],
    controller = new AbortController();
  const system = {
    available: () => true,
    read: (i) => values[i],
    write: (i, value) => {
      values[i] = value;
    },
    notify: () => {},
    move: process.platform === "win32" ? windowsSystem().move : fs.renameSync,
  };
  const run = (text, approve = () => true) =>
    runTask(parseTask(text), {
      folder: () => root,
      system,
      signal: controller.signal,
      tr,
      approve: async (proposal) => {
        reviews.push(proposal);
        return approve(proposal);
      },
    });
  return { at, run, system, values, reviews, controller };
}
test("Windows native commands require the entire request", () => {
  for (const input of [
    "Don't turn on dark mode",
    "turn on dark mode in Chrome",
    "type turn on dark mode",
    "open settings",
    "show my screenshots",
    "delete all my files",
    "turn on dark mode then open mail",
  ])
    assert.equal(parseTask(input), undefined, input);
  for (const input of [
    "Turn on the dark mode.",
    "Switch Windows to dark mode",
    "Please turn on dark mode",
  ])
    assert.deepEqual(parseTask(input), { kind: "theme", light: 0 });
  assert.equal(
    parseTask("Make a folder named Trip Photos in Downloads").root,
    "downloads",
  );
  assert.equal(parseTask("put my screenshots in a folder").root, "desktop");
  assert.equal(parseTask("put my screenshots in Downloads").kind, "invalid");
  assert.equal(
    parseTask("Create a folder on my desktop named Taxes").name,
    "Taxes",
  );
  assert.equal(
    parseTask("Make a folder called Screenshots and put my screenshots in it")
      .kind,
    "organize",
  );
  assert.equal(
    parseTask("make a folder of screenshot and put my screenshot there").kind,
    "organize",
  );
});
test("theme cancellation, stale approval, rollback and verified no-op", async (t) => {
  const { run, values, reviews, system } = fixture(t);
  await run("turn on dark mode", () => false);
  assert.deepEqual(values, [1, 1]);
  await run("turn on dark mode", () => {
    values[0] = 0;
    return true;
  });
  assert.deepEqual(values, [0, 1]);
  values[0] = 1;
  const write = system.write;
  system.write = (i, value) => {
    if (i === 1) throw Error("private");
    write(i, value);
  };
  assert.doesNotMatch(await run("turn on dark mode"), /private/);
  assert.deepEqual(values, [1, 1]);
  system.write = write;
  assert.match(await run("turn on dark mode"), /dark/i);
  assert.deepEqual(values, [0, 0]);
  const count = reviews.length;
  await run("turn on dark mode");
  assert.equal(reviews.length, count);
  await run("turn on light mode");
  assert.deepEqual(values, [1, 1]);
});
test("folder creation stays under the requested root and never silently redirects", async (t) => {
  const { run, at, reviews } = fixture(t);
  for (const name of [
    "..",
    "CON",
    "Lpt1.txt",
    "A/B",
    "A\\B",
    "bad:stream",
    "test and delete files",
    "dir\u202ename",
  ])
    await run("create a folder called " + name);
  assert.equal(reviews.length, 0);
  await run("make a folder named Trip Photos on my desktop", () => false);
  assert.ok(!fs.existsSync(at("Trip Photos")));
  await run("make a folder named Trip Photos on my desktop");
  assert.ok(fs.statSync(at("Trip Photos")).isDirectory());
  assert.match(await run("create folder Trip Photos"), /already/i);
});
test("organizing preflights every file, ignores unrelated images and reviews each move", async (t) => {
  const { run, at, reviews } = fixture(t);
  for (const name of [
    "Screenshot (1).png",
    "Screenshot 2026-01-01.png",
    "photo.jpg",
    "Screenshot.exe",
    "Screenshot.png.lnk",
  ])
    fs.writeFileSync(at(name), name);
  fs.mkdirSync(at("Screenshots"));
  const conflict = at("Screenshots", "Screenshot 2026-01-01.png");
  fs.writeFileSync(conflict, "original");
  await run("put my screenshots in a folder");
  assert.equal(fs.readFileSync(conflict, "utf8"), "original");
  assert.equal(reviews.length, 0);
  fs.unlinkSync(conflict);
  await run("put my screenshots in a folder", () => reviews.length === 1);
  assert.equal(reviews.length, 2);
  assert.equal(fs.readdirSync(at("Screenshots")).length, 1);
  const words = question(reviews[0], tr);
  assert.match(words.title, /move/i);
  assert.ok(words.details.includes(at("Screenshots")));
  assert.ok(words.details.includes("Screenshot"));
  assert.ok(fs.existsSync(at("photo.jpg")));
  assert.ok(fs.existsSync(at("Screenshot.exe")));
});
test("Stop, a changed file and a late conflict cancel the move", async (t) => {
  for (const change of ["stop", "source", "destination"]) {
    const { run, at, controller } = fixture(t);
    fs.mkdirSync(at("Bills"));
    fs.writeFileSync(at("one.pdf"), "sample");
    await run("organize PDFs in Downloads into Bills", () => {
      if (change === "stop") controller.abort();
      if (change === "source") fs.appendFileSync(at("one.pdf"), "changed");
      if (change === "destination")
        fs.writeFileSync(at("Bills", "one.pdf"), "existing");
      return true;
    });
    assert.ok(fs.existsSync(at("one.pdf")));
    assert.equal(
      fs.existsSync(at("Bills", "one.pdf")),
      change === "destination",
    );
  }
});
test("a named move needs separate folder and file approvals and never takes siblings", async (t) => {
  const { run, at, reviews } = fixture(t);
  for (const item of ["one.pdf", "two.pdf"]) fs.writeFileSync(at(item), item);
  const result = await run("move one.pdf from Downloads into Bills");
  assert.match(result, /Files moved: 1/);
  assert.equal(reviews.length, 2);
  assert.equal(fs.readFileSync(at("Bills", "one.pdf"), "utf8"), "one.pdf");
  assert.ok(fs.existsSync(at("two.pdf")));
});
test("links are not destinations and empty searches create nothing", async (t) => {
  const { run, at, reviews } = fixture(t);
  await run("organize screenshots");
  assert.ok(!fs.existsSync(at("Screenshots")));
  fs.mkdirSync(at("other"));
  fs.symlinkSync(at("other"), at("Screenshots"), "junction");
  fs.writeFileSync(at("Screenshot (2).png"), "image");
  await run("organize screenshots");
  assert.equal(reviews.length, 0);
  assert.ok(fs.existsSync(at("Screenshot (2).png")));
});
test("a policy change during approval prevents both writes", async (t) => {
  const { run, system, values } = fixture(t);
  await run("set theme to dark", () => {
    system.available = () => false;
    return true;
  });
  assert.deepEqual(values, [1, 1]);
});
test(
  "the Windows move itself rejects an existing destination",
  { skip: process.platform !== "win32" },
  (t) => {
    const { at, system } = fixture(t);
    fs.writeFileSync(at("old.txt"), "first");
    fs.writeFileSync(at("new.txt"), "second");
    assert.throws(() => system.move(at("old.txt"), at("new.txt")));
    assert.equal(fs.readFileSync(at("old.txt"), "utf8"), "first");
    assert.equal(fs.readFileSync(at("new.txt"), "utf8"), "second");
  },
);
