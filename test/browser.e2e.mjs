import { chromium } from "/opt/node-tools/node_modules/playwright/index.mjs";
const URL_ = process.argv[2] || "http://localhost:4173/";
const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=/tmp/testgen/meeting.wav%noloop", "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ["microphone"] });
// model downloads go through Node (which knows the network proxy)
const page = await ctx.newPage();
page.on("console", (m) => { if (m.type() === "error") console.log("console error:", m.text().slice(0, 300)); });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto(URL_);
await page.evaluate(() => localStorage.setItem("settings", JSON.stringify({ asr: "small", llm: "off", modelHost: "http://localhost:8787/" })));
await page.reload();
await page.screenshot({ path: "/tmp/testgen/01-home.png" });
await page.click("#rec");
await page.waitForTimeout(8000);
await page.screenshot({ path: "/tmp/testgen/02-recording.png" });
await page.waitForTimeout(50000);
await page.click("#stop");
await page.waitForSelector("#go", { timeout: 20000 });
await page.screenshot({ path: "/tmp/testgen/03-detail.png" });
await page.click("#go");
await page.waitForTimeout(15000);
await page.screenshot({ path: "/tmp/testgen/04-processing.png" });
await page.waitForSelector(".speaker", { timeout: 900000 });
await page.screenshot({ path: "/tmp/testgen/05-result.png", fullPage: true });
console.log(await page.$$eval(".speaker b", (els) => els.map((e) => e.textContent)));
console.log((await page.$$eval(".turn", (els) => els.map((e) => e.innerText.replace(/\n/g, " | ")))).join("\n"));
await page.click(".sp-edit");
await page.waitForTimeout(500);
await page.screenshot({ path: "/tmp/testgen/06-speaker-sheet.png" });
await browser.close();
