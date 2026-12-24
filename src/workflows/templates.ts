import { defaultWorkflow, parseScope, type WorkflowDefinition, type WorkflowNode } from "./definition.js";

export interface WorkflowTemplate {
  id: string;
  definition: WorkflowDefinition;
  goal: string;
  example: string;
  outcome: string;
  cost: string;
  requiresArchive: boolean;
}

/** Independent starting points. Once selected, the saved graph alone drives execution. */
export function workflowTemplates(scope: string): WorkflowTemplate[] {
  const archived = parseScope(scope).account !== "bot";
  const data = (name: string, steps: WorkflowNode["type"][]): WorkflowDefinition => {
    const flow = defaultWorkflow(scope, "data");
    const path = ["start" as const, ...steps, "end" as const];
    flow.name = name;
    flow.nodes = path.map((type, i) => ({ id: type, type, config: {}, ...(path[i + 1] ? { next: path[i + 1]! } : {}) }));
    return flow;
  };
  const answer = (name: string, sources: string[], limit: number, minimum: number, instructions: string, text: string) => {
    const flow = defaultWorkflow(scope, "answer");
    flow.name = name;
    for (const node of flow.nodes) {
      if (node.type === "retrieve") node.config = { sources, limit, maxChars: 4000 };
      if (node.type === "condition") node.config = { minimum };
      if (node.type === "answer") node.config = { instructions };
      if (node.type === "text") node.config = { text };
    }
    return flow;
  };
  const modelCost = "AI đánh giá câu hỏi. Khi đủ kết quả, bot gọi AI để soạn câu trả lời và có thể phát sinh phí.";
  return [
    {
      id: "index", definition: data("Làm mới tìm kiếm", ["index_rag"]), requiresArchive: false,
      goal: "Tin đã lưu nhưng tìm theo từ khóa vẫn thiếu kết quả.",
      example: "Đường dẫn đồng nghiệp vừa chia sẻ đã có trong Tin nhắn nhưng chưa tìm thấy ở Kiểm tra RAG.",
      outcome: archived ? "Cập nhật chỉ mục văn bản của tài khoản này. Thử lại từ khóa ở Kiểm tra RAG."
        : "Cập nhật chỉ mục của kho bot theo từng đợt. Không nhập lịch sử từ kho tài khoản.",
      cost: archived ? "Đọc và ghi chỉ mục cục bộ. Không tải thêm tin từ Telegram." : "Cần bộ tạo vector của bot. Không tải thêm tin từ Telegram.",
    },
    {
      id: "sync", definition: data("Bổ sung lịch sử", ["pull_all", "index_rag"]), requiresArchive: true,
      goal: "Lấy thêm tin nhắn và media còn thiếu, sau đó cập nhật tìm kiếm.",
      example: "Nhóm hoạt động từ tháng trước nhưng kho mới có dữ liệu từ tuần này.",
      outcome: "Lưu phần lịch sử được phép đọc. Nếu Telegram yêu cầu chờ, bước lập chỉ mục sẽ đợi đồng bộ xong.",
      cost: "Cần tài khoản kết nối Telegram, băng thông và dung lượng lưu tệp. Có thể chạy nhiều đợt.",
    },
    {
      id: "extract", definition: data("Chắt lọc kiến thức", ["extract_domains", "index_rag"]), requiresArchive: true,
      goal: "Tìm lại điểm chính trong các cuộc thảo luận dài đã lưu.",
      example: "Nhóm bàn nhiều phương án triển khai. Bạn muốn xem lại điều kiện đi kèm từng phương án.",
      outcome: "Tạo bản chắt lọc có nguồn đối chiếu và cập nhật chỉ mục. Mở Kho tri thức để kiểm tra lại tin gốc.",
      cost: "Có thể gửi văn bản tới AI và phát sinh phí. Mỗi lượt chỉ xử lý một phần lịch sử.",
    },
    {
      id: "link", requiresArchive: false,
      definition: answer("Tra lại đường dẫn", archived ? ["bot", "archive"] : ["bot"], 8, 1,
        "Chép nguyên URL có trong trích đoạn và ghi số tin nếu có. Chỉ xác nhận người gửi hoặc ngày gửi khi có bằng chứng. Nếu không khớp, nêu phần chưa xác minh. Không tự tạo đường dẫn.",
        "Mình chưa tìm thấy nguồn phù hợp trong nhóm. Bạn nhớ thêm từ khóa hoặc khoảng thời gian nào không?"),
      goal: "Tìm lại đường dẫn từng được chia sẻ trong nhóm.",
      example: "Tìm lại link bảng xếp hạng đã gửi trong nhóm hôm qua.",
      outcome: "Trích URL và nguồn nếu tìm thấy. Một kết quả chưa chứng minh đúng người gửi hay ngày gửi.",
      cost: modelCost,
    },
    {
      id: "decision", requiresArchive: true,
      definition: answer("Đối chiếu quyết định", ["archive"], 10, 2,
        "Tách nội dung đã thống nhất và đề xuất đang bàn. Chỉ ghi người phụ trách, thời hạn khi tin gốc xác nhận. Nêu số tin cho từng kết luận. Nếu các nguồn mâu thuẫn, nêu rõ hai ý và nói chưa xác định được kết luận cuối cùng.",
        "Mình chưa có đủ trích đoạn để đối chiếu. Bạn cho thêm tên hạng mục hoặc ngày thảo luận nhé."),
      goal: "Phân biệt việc đã chốt với đề xuất còn đang bàn.",
      example: "Nhóm đã chốt lịch triển khai ngày nào, còn vướng việc gì?",
      outcome: "Đối chiếu trích đoạn từ kho tài khoản. Hai kết quả có thể lặp ý, hãy kiểm tra lại nguồn gốc.",
      cost: modelCost,
    },
  ];
}
