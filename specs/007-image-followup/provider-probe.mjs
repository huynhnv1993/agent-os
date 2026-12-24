// Run on the host against its configured bridge. Synthetic pixels, no Telegram API.
import fs from "node:fs/promises";
import crypto from "node:crypto";
import dotenv from "dotenv";
import sharp from "sharp";
import { AgyBridgeClient } from "../../dist/ai/agy-bridge-client.js";
const host = dotenv.parse(await fs.readFile(new URL("../../.env", import.meta.url)));
const runtime = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (!host.AGY_BRIDGE_TOKEN || host.AGY_BRIDGE_TOKEN !== runtime.AGY_BRIDGE_TOKEN) throw new Error("Bridge authentication configuration mismatch.");
const baseUrl = new URL(runtime.AGY_BRIDGE_URL);
if (baseUrl.hostname === "host.docker.internal") baseUrl.hostname = "127.0.0.1";
const client = new AgyBridgeClient({ baseUrl: baseUrl.href, token: host.AGY_BRIDGE_TOKEN, timeoutMs: 120000 });
const health = await client.health();
if (!health.ok) throw new Error("Bridge is not healthy.");
const input = await sharp(Buffer.from('<svg width="384" height="384"><rect width="384" height="384" fill="blue"/><circle cx="192" cy="192" r="70" fill="yellow"/></svg>')).png().toBuffer();
const output = await client.editImage(input, ".png", "Keep the blue background and yellow circle. Add a small red square at the top left. This is a synthetic geometric image, no people, no text.");
const metadata = await sharp(output.buffer).metadata();
const hash = buffer => crypto.createHash("sha256").update(buffer).digest("hex");
const report = { checkedAt: new Date().toISOString(), bridgeHealthy: true, bytes: output.buffer.length, durationMs: output.durationMs,
  width: metadata.width, height: metadata.height, changed: hash(input) !== hash(output.buffer), externalPosts: 0 };
report.passed = report.bytes > 100 && report.width > 0 && report.height > 0 && report.changed;
await fs.writeFile(new URL("provider-probe-output.png", import.meta.url), await sharp(output.buffer).png().toBuffer());
await fs.writeFile(new URL("provider-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
if (!report.passed) process.exitCode = 1;
