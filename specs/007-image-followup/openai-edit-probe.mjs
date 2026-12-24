// Current configured credential, synthetic image, no Telegram delivery or production config changes.
import fs from "node:fs/promises";
import dotenv from "dotenv";
import sharp from "sharp";
const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
const base = env.OPENAI_BASE_URL.replace(/\/+$/, "");
const input = await sharp(Buffer.from('<svg width="256" height="256"><rect width="256" height="256" fill="blue"/><circle cx="128" cy="128" r="50" fill="yellow"/></svg>')).png().toBuffer();
const form = new FormData();
form.set("model", env.OPENAI_IMAGE_MODEL);
form.set("prompt", "Keep the blue background and yellow circle. Add a small red square at the top left. No people, no text.");
form.set("image", new Blob([input], { type: "image/png" }), "synthetic.png");
form.set("size", "1024x1024");
form.set("quality", "low");
const started = Date.now();
const response = await fetch(base + "/images/edits", { method: "POST", headers: { Authorization: "Bearer " + env.OPENAI_API_KEY }, body: form, signal: AbortSignal.timeout(90000) });
const raw = await response.text();
let data;
try { data = JSON.parse(raw); } catch { data = {}; }
const report = { checkedAt: new Date().toISOString(), host: new URL(base).hostname, model: env.OPENAI_IMAGE_MODEL,
  status: response.status, contentType: response.headers.get("content-type"), durationMs: Date.now() - started, externalPosts: 0,
  imageReturned: Boolean(data.data?.[0]?.b64_json || data.data?.[0]?.url),
  error: response.ok ? undefined : String(data.error?.message ?? data.message ?? raw).replaceAll(env.OPENAI_API_KEY, "[redacted]").slice(0, 500) };
if (data.data?.[0]?.b64_json) {
  const image = await sharp(Buffer.from(data.data[0].b64_json, "base64")).png().toBuffer();
  await fs.writeFile(new URL("openai-edit-probe-output.png", import.meta.url), image);
  report.outputBytes = image.length;
}
report.passed = response.ok && report.imageReturned;
await fs.writeFile(new URL("openai-edit-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
if (!report.passed) process.exitCode = 1;
