import {
  embedCognitiveAssetAllAspects,
  type CognitiveAssetInput,
  type CognitiveAssetStore,
  type SimpleTextEmbedder,
} from "../storage/cognitive-asset-store.js";
import { normalizeVietnameseSearchText } from "../storage/group-memory-db.js";

export const DEFAULT_VAULT_ACTION_PLAYBOOKS: readonly CognitiveAssetInput[] = [
  {
    assetType: "playbook",
    domain: "general",
    problemArchetype:
      "Đánh giá, thẩm định, góp ý, khoanh vùng, đánh dấu hoặc chỉ điểm lỗi trên sơ đồ, bản vẽ mặt bằng, kiến trúc hoặc ảnh chụp màn hình",
    title: "Thẩm định & Khoanh vùng Trực quan trên Bản vẽ / Sơ đồ Kỹ thuật",
    coreMechanism:
      "Khi đánh giá bản vẽ kỹ thuật, sơ đồ bố trí thiết bị, mặt bằng hoặc giao diện — hoặc khi người dùng yêu cầu khoanh, đánh dấu trực quan lên hình — bot phải vừa nhận xét bằng chữ vừa gọi `annotate_image` để khoanh tròn/khung/mũi tên kèm nhãn ngắn trực tiếp lên ảnh gốc.",
    domainRules: [
      "Khi phân tích sơ đồ/bản vẽ có các điểm cần tối ưu hoặc cảnh báo, BẮT BUỘC gọi `annotate_image` để đánh dấu trực quan lên ảnh gốc.",
      "Không dùng `annotate_faces` cho sơ đồ/bản vẽ và không dùng `edit_photo` vì AI vẽ lại sẽ làm biến dạng chữ và bố cục kỹ thuật.",
      "Nếu có ảnh gốc trong mạch hội thoại và đủ công cụ, thực hiện khoanh ảnh ngay trong lượt hiện tại — cấm chỉ hứa 'rút kinh nghiệm lần sau'.",
    ],
    thinkingSteps: [
      "1. Xác định các vùng trọng điểm hoặc điểm yếu cần chỉ rõ theo tọa độ phần trăm (xPct, yPct từ 0..100)",
      "2. Gọi `annotate_image` với các shape `circle` / `rect` / `arrow`, mã màu theo mức độ (red/amber/blue/green) và nhãn ngắn gọn",
      "3. Giải thích chi tiết từng điểm #1..#N trong phần trả lời văn bản",
    ],
    customizableParams: [
      { name: "diagram_type", description: "Loại hình ảnh (sơ đồ lắp đặt, bản vẽ mặt bằng, UI wireframe, ảnh lỗi)" },
    ],
    failureBoundaries: [
      "Không gọi `annotate_image` cho ảnh chân dung chỉ hỏi định danh người (hãy dùng `annotate_faces`).",
    ],
    requiredTools: ["annotate_image"],
    parentIds: [],
    lifecycle: "canonical",
    createdBy: "SystemSeed(v17)",
  },
  {
    assetType: "playbook",
    domain: "general",
    problemArchetype: "Định danh, đếm số lượng hoặc khoanh vùng khuôn mặt thành viên trong ảnh chụp",
    title: "Định danh & Khoanh vùng Khuôn mặt Thành viên trong Ảnh",
    coreMechanism:
      "Sử dụng bộ trích xuất sinh trắc học cục bộ qua `annotate_faces` để vẽ khung màu, đánh số #1..#N từ trái sang phải và gắn tên thành viên đã khớp trực tiếp lên ảnh gốc.",
    domainRules: [
      "Luôn dùng `annotate_faces` khi người dùng hỏi có ai trong ảnh hoặc nhờ khoanh mặt thành viên.",
      "Không tự bịa tên thành viên nếu chưa có độ khớp sinh trắc học rõ ràng.",
    ],
    thinkingSteps: [
      "1. Kiểm tra thông tin nhận diện khuôn mặt cục bộ đính kèm trong prompt",
      "2. Gọi `annotate_faces` lên ảnh gốc để gắn nhãn trực quan",
    ],
    customizableParams: [],
    failureBoundaries: [
      "Không dùng `annotate_faces` cho sơ đồ kỹ thuật, bản vẽ CAD hoặc tài liệu không có khuôn mặt người.",
    ],
    requiredTools: ["annotate_faces"],
    parentIds: [],
    lifecycle: "canonical",
    createdBy: "SystemSeed(v17)",
  },
  {
    assetType: "wisdom",
    domain: "general",
    problemArchetype:
      "Người dùng góp ý cách trình bày tốt hơn hoặc yêu cầu bổ sung hành động ngay sau câu trả lời vừa xong",
    title: "Kỷ luật Thực thi Ngay khi Nhận Góp ý Hành động (Act-Now)",
    coreMechanism:
      "Khi thành viên hoặc Admin góp ý bot nên làm gì tốt hơn cho nội dung vừa xử lý (ví dụ: khoanh lên ảnh, tạo bình chọn, lập lịch nhắc, tra cứu lại) và dữ liệu + công cụ phù hợp đã có sẵn, bot phải thực hiện hành động đó ngay lập tức thay vì trả lời hứa hẹn chung chung cho lần sau.",
    domainRules: [
      "Cấm trả lời suông 'rút kinh nghiệm lần sau em sẽ...' khi công cụ thực hiện đã sẵn sàng ngay trong lượt hiện tại.",
      "Chỉ nêu giới hạn kỹ thuật nếu thực sự thiếu dữ liệu hoặc không tồn tại công cụ đáp ứng.",
    ],
    thinkingSteps: [
      "1. Đối chiếu góp ý của người dùng với ngữ cảnh/ảnh vừa xử lý ở lượt ngay trước",
      "2. Kiểm tra danh sách công cụ khả dụng và gọi công cụ tương ứng ngay lập tức",
    ],
    customizableParams: [],
    failureBoundaries: [
      "Không tự ý thực hiện hành động phá hủy hoặc vượt quyền RBAC của người gọi.",
    ],
    requiredTools: [],
    parentIds: [],
    lifecycle: "canonical",
    createdBy: "SystemSeed(v17)",
  },
  {
    assetType: "playbook",
    domain: "general",
    problemArchetype: "Nhóm cần lấy biểu quyết, bình chọn hoặc chốt phương án ăn uống/lịch họp tập thể",
    title: "Tạo Bình chọn Tập thể Nhanh bằng Telegram Poll",
    coreMechanism:
      "Khi cuộc trò chuyện cần thống nhất giữa nhiều lựa chọn hoặc người dùng đề nghị lập vote/poll, gọi ngay `create_poll` với các phương án ngắn gọn rõ ràng.",
    domainRules: [
      "Mỗi lựa chọn trong `create_poll` giữ gọn <= 100 ký tự, từ 2 đến 10 lựa chọn.",
    ],
    thinkingSteps: [
      "1. Tổng hợp các phương án đang được bàn trong mạch chat",
      "2. Gọi `create_poll` ngay thay vì chỉ liệt kê câu hỏi bằng chữ",
    ],
    customizableParams: [],
    failureBoundaries: [
      "Không tạo poll cho câu hỏi chỉ có 1 đáp án sự thật cố định.",
    ],
    requiredTools: ["create_poll"],
    parentIds: [],
    lifecycle: "canonical",
    createdBy: "SystemSeed(v17)",
  },
];

/**
 * Idempotently seeds canonical Action Playbooks into the Global Vault (`knowledge_vault.sqlite`)
 * and embeds dual-aspect vectors when `embedder` is available.
 */
export async function ensureDefaultActionPlaybooks(
  cognitiveStore: CognitiveAssetStore,
  embedder?: SimpleTextEmbedder,
): Promise<{ seeded: number; embedded: number }> {
  const existing = cognitiveStore.listAssets("vault", { includeExtinct: true, limit: 100 });
  const existingTitles = new Set(existing.map((a) => normalizeVietnameseSearchText(a.title)));

  let seeded = 0;
  let embedded = 0;

  for (const seed of DEFAULT_VAULT_ACTION_PLAYBOOKS) {
    const normTitle = normalizeVietnameseSearchText(seed.title);
    if (existingTitles.has(normTitle)) continue;
    const res = cognitiveStore.upsertAsset("vault", seed);
    if (res.asset) {
      seeded += 1;
      existingTitles.add(normTitle);
      if (embedder) {
        const ok = await embedCognitiveAssetAllAspects(cognitiveStore, embedder, "vault", res.asset).catch(
          () => false,
        );
        if (ok) embedded += 1;
      }
    }
  }

  return { seeded, embedded };
}
