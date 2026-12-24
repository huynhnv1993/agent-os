import { expect, it, vi } from "vitest";
import sharp from "sharp";
import { imageRequestContext, reviewGeneratedImage } from "../src/ai/image-review.js";
import type { AiGenerationContext } from "../src/ai/generation-context.js";

const sample = () => sharp({ create: { width: 128, height: 128, channels: 3, background: "red" } }).png().toBuffer();

it("uses the direct human reply and preserves recent same-speaker scene constraints without mixing threads or archived evidence", () => {
  const now = Date.now();
  const base = { userId: 4, chatId: -7, topicId: 9, timestampMs: now, speaker: "A", text: "Wrong" };
  const turns = [{ ...base, text: "Original scene" }, { ...base, userId: 3 }, { ...base, chatId: -5 },
    { ...base, timestampMs: now - 25 * 60_000 }, { ...base, topicId: 10 }, { ...base, origin: "transcript" as const },
    { ...base, userId: 0 }, { ...base, text: "Tạo lại ảnh đi, sửa giờ" }];
  const current = "Tạo lại ảnh đi, sửa giờ";
  const context = imageRequestContext(current, base, turns);
  expect(context).toEqual({ current, previous: ["Original scene"] });
  expect(imageRequestContext("làm lại", base, turns, "A balloon in the park")).toEqual({
    current: "làm lại", reply: "A balloon in the park",
  });
  expect(imageRequestContext("vẽ hình mới", base, turns)).toEqual({ current: "vẽ hình mới" });
});

it("checks pixels, current instructions and explicit reference without giving the reviewer tools", async () => {
  const generate = vi.fn(async (_prompt: string, opts?: { context?: AiGenerationContext }) => {
    expect(opts?.context).toMatchObject({ allowedActions: [], phase: "assessment",
      images: [{ mimeType: "image/jpeg", width: 128, height: 128, base64: expect.stringMatching(/^\/9j/) }] });
    expect(JSON.parse(opts!.context!.messages[1]!.content)).toEqual({ current: "Vẽ lại màu đỏ", reply: "Một hình vuông" });
    return { text: '{"scene":"match","details":"match"}', durationMs: 1, provider: "proxy" as const };
  });
  await reviewGeneratedImage({ generate }, await sample(), { current: "Vẽ lại màu đỏ", reply: "Một hình vuông" });
  expect(generate).toHaveBeenCalledOnce();
});

it.each(['{"scene":"mismatch","details":"match"}', '{"scene":"match","details":"uncertain"}',
  '{"scene":"match","details":"mismatch"}', '{"scene":"match","details":"match","actions":[]}', "yes", ""])
("withholds wrong scenes, illegible details and invalid model verdicts (%s)", async text => {
  const generate = vi.fn(async () => ({ text, durationMs: 1, provider: "proxy" as const }));
  await expect(reviewGeneratedImage({ generate }, await sample(), { current: "A clock" })).rejects.toThrow(/chưa gửi/i);
});

it("does not send invalid pixels or expired requests for inference", async () => {
  const generate = vi.fn();
  await expect(reviewGeneratedImage({ generate }, Buffer.from("bad"), { current: "A clock" })).rejects.toThrow(/chưa gửi/i);
  await expect(reviewGeneratedImage({ generate }, await sample(), { current: "A clock", deadlineMs: Date.now() - 1 })).rejects.toThrow(/chưa gửi/i);
  expect(generate).not.toHaveBeenCalled();
});
