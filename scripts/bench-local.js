// Synthetic images and a delayed fake connector. No screen or account access.
const { app, nativeImage } = require("electron");
const { setTimeout: delay } = require("node:timers/promises");
const { Subscription } = require("../app/codex");
const { smallChange, leftText } = require("../app/controls/review");
const scroll = require("../app/controls/outcome").scrollCheck(nativeImage);
app.setPath("userData", process.argv[2]);
class Fake {
  async account() {
    await delay(80);
    return true;
  }
  async request(method) {
    if (method === "config/read") return { config: {} };
    if (method === "model/list")
      return { data: [{ model: "mock", inputModalities: ["image"] }] };
    if (method === "thread/start") return { thread: { id: "test" } };
    throw Error(method);
  }
  close() {}
}
async function voice() {
  const client = new Subscription(
    null,
    {
      localVoice: true,
      request: async () => {
        await delay(100);
        return Response.json({ status: "ok" });
      },
    },
    Fake,
  );
  await client.voiceReady();
  client.close();
}
async function run() {
  const width = 1440,
    height = 810;
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 12; y < height; y += 24)
    pixels.fill(60, y * width * 4, (y * width + 980) * 4);
  const encode = () =>
    "data:image/jpeg;base64," +
    nativeImage
      .createFromBitmap(pixels, { width, height })
      .toJPEG(78)
      .toString("base64");
  const a = encode();
  pixels.fill(0, width * 100 * 4, (width * 100 + 48) * 4);
  const b = encode();
  const area = { x: 0, y: 0, w: 800, h: 200 };
  for (const [name, check] of Object.entries({
    voice,
    scrollUnchanged: () => scroll(a, a, { x: 500, y: 500, dy: 120 }),
    smallChange: () => smallChange(a, b, area),
    leftText: () => leftText(a, b, area, "sample"),
  })) {
    await check();
    const times = [];
    for (let i = 0; i < (check === voice ? 7 : 31); i++) {
      const start = performance.now();
      await check();
      times.push(performance.now() - start);
    }
    console.log(
      name,
      times.sort((x, y) => x - y)[times.length >> 1].toFixed(2),
      "ms median",
    );
  }
}
app
  .whenReady()
  .then(run)
  .then(
    () => app.quit(),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
