import type { AnalyticsEngineDb, DomainClass } from "../storage/analytics-engine-db.js";
import { normalizeVietnameseSearchText } from "../storage/group-memory-db.js";

export interface DefaultPlaybookSeed {
  domain: string;
  title: string;
  domainClass: DomainClass;
  methodologyMd: string;
  pitfalls: string[];
}

export const DEFAULT_DOMAIN_PLAYBOOKS: readonly DefaultPlaybookSeed[] = [
  {
    domain: "xsmb",
    title: "Phân tích Thống kê XSMB / Lô đề (Miền Ngẫu nhiên i.i.d.)",
    domainClass: "iid_random",
    methodologyMd: [
      "- Bản chất: Mỗi kỳ quay XSMB là biến cố ngẫu nhiên độc lập (27 giải lô 00-99 => xác suất 1 số xuất hiện ít nhất 1 nháy ~23.77%).",
      "- Phân tách trường phái theo gu người hỏi: (1) Tần suất nóng (hot frequency), (2) Lô gan (gap since last seen), (3) Cân bằng đầu-đuôi / lô rơi.",
      "- Quy tắc dẫn chứng: Luôn tách rõ dữ liệu thống kê quá khứ khỏi xác suất kỳ sau; luôn đối chiếu sổ kèo (prediction_ledger) & Random Baseline (23.77%); tuyệt đối không cam kết chắc thắng.",
    ].join("\n"),
    pitfalls: [
      "Ngụy biện con bạc (Gambler's Fallacy): tin rằng lô gan lâu ngày 'bắt buộc sắp về'.",
      "Overfitting/p-hacking trên < 30 kỳ dữ liệu rồi tưởng tìm ra công thức thắng nhà cái.",
      "Đưa số chay không nêu ngày dữ liệu, nguồn và tỷ lệ trúng thực tế so với ngẫu nhiên.",
    ],
  },
  {
    domain: "stock_vn",
    title: "Phân tích Cổ phiếu Việt Nam (Miền Có Tín Hiệu)",
    domainClass: "signal_driven",
    methodologyMd: [
      "- Kết hợp đa lớp: (1) Xu hướng giá (SMA ngắn/dài, momentum), (2) Xác nhận dòng tiền/thanh khoản (volume), (3) Biến động & rủi ro (volatility, Z-score), (4) Bối cảnh vĩ mô/tin doanh nghiệp.",
      "- Quy tắc kiểm chứng: Mọi cải tiến chiến lược phải chạy Walk-Forward Backtest (không look-ahead bias) và so sánh với Naive Baseline.",
      "- Trình bày: Luôn nêu rõ giả định, vùng rủi ro/cắt lỗ và điều kiện làm sai giả thuyết (falsifier); chỉ mang tính phân tích tham khảo.",
    ].join("\n"),
    pitfalls: [
      "Nhìn 1 chỉ báo đơn lẻ (như RSI hoặc 1 phiên tăng) mà bỏ qua thanh khoản và xu hướng chính.",
      "Look-ahead bias hoặc đánh giá trên quá ít phiên (< 20 phiên).",
    ],
  },
  {
    domain: "gold_vn",
    title: "Phân tích Giá Vàng SJC / Thế Giới (Miền Có Tín Hiệu)",
    domainClass: "signal_driven",
    methodologyMd: [
      "- Theo dõi song song: giá vàng SJC trong nước (mua/bán & chênh lệch spread), giá XAU/USD thế giới và tỷ giá USD/VND.",
      "- Phân tích xu hướng trung hạn (SMA/momentum) kết hợp rủi ro chênh lệch mua-bán trước khi kết luận.",
    ].join("\n"),
    pitfalls: [
      "Bỏ qua chênh lệch mua-bán (spread) khiến tính sai điểm hòa vốn thực tế.",
    ],
  },
  {
    domain: "general_analytics",
    title: "Khung Phân Tích & Suy Luận Đa Lĩnh Vực",
    domainClass: "signal_driven",
    methodologyMd: [
      "- Luồng 4 bước: (1) Phân chia bài toán (mục tiêu, mốc thời gian, biến số chính) -> (2) Thu thập số liệu gốc -> (3) Tính toán định lượng bằng công cụ thật (không tính nhẩm) -> (4) Tổng hợp đa góc nhìn + mức độ bất định + điều kiện sai.",
    ].join("\n"),
    pitfalls: [
      "Kết luận theo cảm tính thiếu dẫn chứng định lượng hoặc trộn lẫn ý kiến cá nhân với sự thật đo được.",
    ],
  },
];

export function detectDomainFromText(text: string): string | undefined {
  const norm = normalizeVietnameseSearchText(text);
  if (/\b(?:xsmb|xo\s+so|lo\s+de|lo\s+gan|vietlott|bach\s+thu|song\s+thu|tan\s+suat\s+lo|chot\s+con\s+\d{2})\b/.test(norm)) {
    return "xsmb";
  }
  if (/\b(?:co\s+phieu|chung\s+khoan|vnindex|vn30|ma\s+ck|fpt|vcb|hpg|ssi|mwg|rsi|sma)\b/.test(norm)) {
    return "stock_vn";
  }
  if (/\b(?:gia\s+vang|vang\s+sjc|vang\s+nhan|xauusd)\b/.test(norm)) {
    return "gold_vn";
  }
  if (/\b(?:phan\s+tich|backtest|thuat\s+toan|du\s+bao|kpi|poker|pot\s+odds|ev)\b/.test(norm)) {
    return "general_analytics";
  }
  return undefined;
}

/**
 * Ensures default playbooks exist for a group cleanly (idempotent — does not overwrite customized versions).
 */
export function ensureDefaultPlaybooks(analyticsDb: AnalyticsEngineDb, chatId: number): void {
  for (const seed of DEFAULT_DOMAIN_PLAYBOOKS) {
    if (!analyticsDb.getPlaybook(chatId, seed.domain)) {
      analyticsDb.upsertPlaybook(chatId, seed);
    }
  }
}
