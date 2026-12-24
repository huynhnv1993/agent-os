import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import dotenv from "dotenv";
import { TelegramClient } from "telegram";
import { LogLevel } from "telegram/extensions/Logger.js";
import { StringSession } from "telegram/sessions/index.js";

dotenv.config();

async function main(): Promise<void> {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("=========================================================");
    console.log("🔐 Tạo TELEGRAM_SESSION_STRING cho MTProto Read-Only Observer");
    console.log("   (Khuyến nghị dùng 1 tài khoản Telegram phụ; bot CHỈ ĐỌC,");
    console.log("    tuyệt đối không gửi tin từ tài khoản này.)");
    console.log("   Lấy API_ID & API_HASH miễn phí tại: https://my.telegram.org");
    console.log("=========================================================\n");

    const envApiId = process.env.TELEGRAM_API_ID?.trim() || "";
    const envApiHash = process.env.TELEGRAM_API_HASH?.trim() || "";

    const apiIdStr = envApiId || (await rl.question("Nhập TELEGRAM_API_ID: ")).trim();
    const apiHash = envApiHash || (await rl.question("Nhập TELEGRAM_API_HASH: ")).trim();
    const apiId = Number(apiIdStr);

    if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
      throw new Error("TELEGRAM_API_ID hoặc TELEGRAM_API_HASH không hợp lệ.");
    }

    const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
      connectionRetries: 5,
    });
    client.setLogLevel(LogLevel.WARN);

    await client.start({
      phoneNumber: async () => (await rl.question("Số điện thoại Telegram (vd +84901234567): ")).trim(),
      password: async () => (await rl.question("Mật khẩu 2FA (bỏ trống nếu không bật): ")).trim(),
      phoneCode: async () => (await rl.question("Mã OTP Telegram vừa gửi: ")).trim(),
      onError: (err) => console.error("Lỗi đăng nhập:", err.message),
    });

    const sessionString = client.session.save() as unknown as string;

    const envPath = path.resolve(process.cwd(), ".env");
    try {
      let envText = await fs.readFile(envPath, "utf8");
      const upsert = (key: string, val: string): void => {
        const regex = new RegExp(`^${key}=.*$`, "m");
        if (regex.test(envText)) {
          envText = envText.replace(regex, `${key}=${val}`);
        } else {
          envText = `${envText.trimEnd()}\n${key}=${val}\n`;
        }
      };
      upsert("MTPROTO_ENABLED", "true");
      upsert("TELEGRAM_API_ID", String(apiId));
      upsert("TELEGRAM_API_HASH", apiHash);
      upsert("TELEGRAM_SESSION_STRING", sessionString);
      await fs.writeFile(envPath, envText, "utf8");
      console.log("\n✅ Đăng nhập thành công và ĐÃ TỰ ĐỘNG lưu TELEGRAM_SESSION_STRING + bật MTPROTO_ENABLED=true vào .env!");
      console.log("   Giờ chỉ cần khởi động lại bot (hoặc báo OSIN khởi động lại bot) là xong!");
    } catch {
      console.log("\n✅ Đăng nhập thành công! Dán 4 dòng sau vào file .env (tuyệt đối KHÔNG chia sẻ):\n");
      console.log("MTPROTO_ENABLED=true");
      console.log(`TELEGRAM_API_ID=${apiId}`);
      console.log(`TELEGRAM_API_HASH=${apiHash}`);
      console.log(`TELEGRAM_SESSION_STRING=${sessionString}`);
    }

    await client.disconnect();
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error("❌ Thất bại:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
