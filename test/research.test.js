const test = require("node:test");
const assert = require("node:assert/strict");
const {
  classify: research,
  observe,
  context,
  incomplete,
  report,
  remember,
  navigationOnly,
} = require("../app/research");

const goal =
  "Find the current Orbit.js LTS version. Find the latest Quill for Windows version. Provide direct 64-bit Windows installer links from official sources. Perform the task without downloading or installing anything.";
const page = (url, before, title = "Windows installer") => ({
  url: "https://quill-scm.test/windows",
  content: before,
  installers: [{ title, before, url: "https://cdn.test/" + url }],
});
test("a no-download condition keeps both product goals and only the requested LTS channel", () => {
  const task = research(goal);
  assert.deepEqual(task.items, [
    { name: "Orbit.js", lts: true },
    { name: "Quill", lts: false },
  ]);
  assert.equal(task.arch, "x64");
  assert.equal(research("Do not browse. " + goal), undefined);
  assert.equal(
    research("Install the latest Quill version on my PC"),
    undefined,
  );
  assert.equal(
    research("Find the latest Quill version and run a local test"),
    undefined,
  );
});
test("carry only the public goal to a related correction and expire it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const memory = {};
  const task = research(goal);
  remember(memory, task, "test");
  assert.equal(
    research("Can you verify the Quill installer link again?", memory.last)
      .goal,
    goal,
  );
  assert.equal(
    research("Check the latest Quill for Windows version.", memory.last).goal,
    goal,
  );
  assert.equal(
    research("Find the latest Cedar for Windows version.", memory.last).follow,
    false,
  );
  assert.equal(
    research("Can you check the Quill result?", memory.last).goal,
    goal,
  );
  assert.equal(
    research("No, use the official Quill website.", memory.last).goal,
    goal,
  );
  assert.equal(
    research("Check my local Quill repository", memory.last),
    undefined,
  );
  assert.equal(research("What time is it?", memory.last), undefined);
  assert.equal(
    research("Research a different article about trees online", memory.last)
      .follow,
    false,
  );
  t.mock.timers.tick(300001);
  assert.equal(memory.last, undefined);
  remember(memory, research("Look up https://quill.test/?q=example"), "test");
  assert.equal(memory.last, undefined);
});
test("wrong host, source builds, wrong versions, wrong architectures and duplicates never fill missing items", () => {
  const task = research(goal);
  const valid = page(
    "Quill-3.4.5-64-bit.exe",
    "Latest Quill for Windows 3.4.5",
  );
  for (const bad of [
    { ...valid, url: "https://quill.example.test/windows" },
    page("Quill-3.4.5-arm64.exe", valid.content),
    page("Quill-3.4.5-64-bit.exe", valid.content, "32-bit installer"),
    page("Quill-3.0.0-x64.msi", valid.content),
    page("Quill-3.4.5-x64.zip", valid.content),
    page("Quill-3.4.5-x64.exe", "Latest 3.5.0 Archived 3.4.5"),
    page("Quill-3.4.5-x64.exe", "Latest source release 3.4.5"),
    page("Other-3.4.5-x64.exe", valid.content),
    page("Quill-3.4.5-x64.exe", "Latest 3.5.0 Older releases", "3.4.5 Windows"),
  ]) {
    observe(task, bad);
    assert.doesNotMatch(report(task), /https:/, JSON.stringify(bad));
  }
  observe(task, valid);
  observe(task, valid);
  assert.equal(incomplete(task, ""), true);
  assert.match(context(task), /Missing evidence: Orbit\.js LTS\./);
  assert.match(report(task), /Quill 3\.4\.5/);
  assert.match(report(task), /Orbit\.js LTS — unverified/);
  observe(task, page("Quill-4.0.0-x64.exe", "Latest Windows 4.0.0"));
  assert.doesNotMatch(report(task), /https:/);
});
test("release version checks require a live platform page and an observed version", () => {
  const task = research("What is the latest Quill for Windows version?");
  observe(task, {
    url: "https://unrelated.test/windows",
    content: "Latest Windows 1.1.1",
  });
  assert.equal(incomplete(task), true);
  observe(task, {
    url: "https://quill.test/",
    content: "Latest source version 9.0.0",
  });
  assert.equal(incomplete(task), true);
  observe(task, {
    url: "https://quill.test/windows",
    content: "Latest Windows version 3.5.1. Archived 1.2.0",
  });
  assert.equal(incomplete(task), false);
  assert.match(report(task), /Quill 3\.5\.1/);
  assert.doesNotMatch(report(task), /2\.4\.5|1\.2\.0|9\.0\.0|1\.1\.1/);
});
test("installer browsing permits a search, never a click, a run effect or a direct download", () => {
  const step = (action, text) => ({ action, text, effect: "none" });
  const search = [
    step("press", "primary+l"),
    step("type", "Quill official site"),
    step("press", "enter"),
  ];
  assert.equal(navigationOnly(search), true);
  assert.equal(navigationOnly([...search, step("click")]), false);
  assert.equal(navigationOnly([step("click")]), false);
  assert.equal(navigationOnly([step("open", "terminal")]), false);
  assert.equal(
    navigationOnly([{ ...step("open", "chrome"), effect: "run" }]),
    false,
  );
  search[1].text = "https://quill.test/setup.exe";
  assert.equal(navigationOnly(search), false);
});
