import { describe, expect, it } from "vitest";
import { renderJobProgress, renderMemberTree } from "../src/admin/web/inspectors.js";

describe("profile execution receipts", () => {
  it("does not label an evidence-backed profile missing just because no tone was inferred", () => {
    const html=renderMemberTree({member:{userId:7},branches:[{key:"91:-1001",chatId:-1001,
      archive:{count:3},analyzed:3,profile:{communicationStyle:{},interests:["Đồng bộ dữ liệu"]},
    }]},"91:-1001");
    expect(html).toContain("Đã có hồ sơ; chưa ghi nhận giọng điệu");
    expect(html).toContain("3 tin đã phân tích");
    expect(html).not.toContain("Chưa có hồ sơ giao tiếp");
    expect(html).not.toContain("Tạo hồ sơ cho nhóm này");
  });
  it("renders actual steps and distinguishes skipped inference from success", () => {
    const html = renderJobProgress({status:"completed",detail:"Thiếu mẫu",trace:[
      {id:"read",status:"done",count:2,detail:"Hai tin phù hợp"},
      {id:"model",status:"skipped",count:0,detail:"Cần thêm dữ liệu"},
      {id:"validate",status:"done",count:0,detail:"Không có nhận xét"},
      {id:"save",status:"done",count:0,detail:"Chưa tạo hồ sơ"},
    ]});
    expect(html).toContain("Luồng xử lý thực tế (4 bước)");
    expect(html).toContain("<strong>Gọi AI</strong> · Bỏ qua · 0");
    expect(html).toContain("Chưa tạo hồ sơ");
  });
  it("does not invent a trace for queued jobs and escapes receipt text", () => {
    expect(renderJobProgress({status:"queued",detail:"Đang chờ"})).not.toContain("Luồng xử lý thực tế");
    const html=renderJobProgress({status:"failed",detail:"<script>bad</script>",trace:[
      {id:"model",status:"error",count:0,detail:'<img src=x onerror="bad">'},
    ]});
    expect(html).toContain("&lt;script&gt;bad&lt;/script&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("<strong>Gọi AI</strong> · Lỗi · 0");
  });
});
