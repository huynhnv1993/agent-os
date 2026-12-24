import { ArchiveDeferredError, type ArchivePullPass } from "../storage/account-archive-service.js";
import type { ActionOutcome, ActionRequestRecord, ActionResultRecord } from "./action-worker.js";

export interface AdminActionServices {
  allowed: (chatId: number) => boolean;
  pull: (chatId: number, account: string) => Promise<ArchivePullPass>;
  index: (chatId: number) => Promise<{ groupsScanned: number; itemsEmbedded: number }>;
  indexArchive?: (req: ActionRequestRecord) => Promise<ActionOutcome>;
  analyze: (chatId: number) => Promise<Array<{ status: string; distilledCount: number }>>;
  extract?: (req: ActionRequestRecord) => Promise<ActionOutcome>;
  profileMember?: (req: ActionRequestRecord) => Promise<ActionOutcome>;
}

export async function executeAdminAction(req: ActionRequestRecord, previous: ActionResultRecord | undefined,
  services: AdminActionServices): Promise<ActionOutcome> {
  if (!services.allowed(req.chatId)) throw new Error("Nhóm bị tắt hoặc nằm ngoài phạm vi cho phép.");
  if (req.action === "extract_domains" && services.extract) return services.extract(req);
  if (req.action === "analyze_archive_member" && services.profileMember) return services.profileMember(req);
  if (req.action === "pull_all") {
    let pass: ArchivePullPass;
    try { pass = await services.pull(req.chatId, req.account); }
    catch (error) {
      if (!(error instanceof ArchiveDeferredError)) throw error;
      return { status: "running", retryAt: error.retryAt,
        ...(previous?.progress ? { progress: previous.progress } : {}),
        detail: error.reason === "collector_busy"
          ? "Bộ thu thập đang xử lý một lượt khác; worker tiếp tục việc khác và tự thử lại sau. Checkpoint được giữ nguyên."
          : "Telegram yêu cầu chờ; tác vụ sẽ tự tiếp tục sau thời gian thử lại." };
    }
    const prior = previous?.progress;
    const sweepStarted = pass.scanStart === "" || Boolean(prior?.sweepStarted);
    const mediaPending = pass.mediaPending > 0 || (pass.scanStart !== "" && Boolean(prior?.mediaPending));
    const progress = { sweepStarted: pass.scanEnd === "" ? false : sweepStarted,
      mediaPending: pass.scanEnd === "" ? false : mediaPending,
      messagesProcessed: (prior?.messagesProcessed ?? 0) + pass.messagesProcessed,
      mediaSaved: (prior?.mediaSaved ?? 0) + pass.mediaSaved };
    const complete = pass.historyComplete && sweepStarted && pass.scanEnd === "" && !mediaPending;
    return { status: complete ? "completed" : "running", progress, retryAt: pass.retryAt,
      detail: `${complete ? "Đã quét hết lịch sử Telegram trả về và lượt kiểm tra media" : "Đang đồng bộ theo từng lượt"}. `
        + `Đã xử lý ${progress.messagesProcessed} bản ghi, tải ${progress.mediaSaved} tệp trong tác vụ. `
        + `${pass.mediaPending} media còn chờ trong phần vừa xét; ${pass.mediaUnavailable} chỉ có metadata. `
        + (complete ? "Không bao gồm nội dung đã xoá, bị ẩn hoặc bị bảo vệ." : "Tiếp tục theo quota và thời gian thử lại; có thể đóng trang.") };
  }
  if (req.action === "index_rag") {
    if (req.account !== "bot" && services.indexArchive) return services.indexArchive(req);
    const result = await services.index(req.chatId);
    if (!result.groupsScanned) throw new Error("Model embedding chưa sẵn sàng; chưa lập chỉ mục.");
    return { status: "completed", detail: `Đã tạo ${result.itemsEmbedded} embedding cho nguồn đã có trong RAG của nhóm này. `
      + "Mỗi lượt tối đa 150 nguồn; archive chưa được tự nhập vào kho RAG." };
  }
  if (req.action === "analyze_members") {
    const results = await services.analyze(req.chatId);
    const updated = results.filter(r => r.status === "updated").length;
    const errors = results.filter(r => r.status === "error").length;
    return { status: errors ? "failed" : "completed", detail: `Đã cập nhật ${updated} hồ sơ; ${errors} lỗi; `
      + `${results.reduce((n, r) => n + r.distilledCount, 0)} mục tri thức được lưu. Thành viên từ chối phân tích được bỏ qua.` };
  }
  throw new Error("Tác vụ trích xuất domain chưa có bộ thực thi; không có dữ liệu nào được thay đổi.");
}
