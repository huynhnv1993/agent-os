/** Payload budget shared by automatic RAG and cognitive guidance, excluding prompt headings. */
export const MAX_RETRIEVED_CONTEXT_CHARS = 2300;

/** Keep each evidence block intact. An omitted condition must never leave its claim behind. */
export function packEvidenceBlocks(blocks: readonly string[], options: { maxChars: number; header?: string }) {
  const maxChars = Number.isFinite(options.maxChars) ? Math.max(0, Math.floor(options.maxChars)) : 0;
  const header = options.header?.trim() ?? "";
  const includedIndices: number[] = [];
  const omittedIndices: number[] = [];
  const cleanBlocks = blocks.map(block => block.trim());
  const render = (notice = ""): string => [header, ...includedIndices.map(i => cleanBlocks[i]!), notice]
    .filter(Boolean).join("\n");
  for (const [index, block] of cleanBlocks.entries()) {
    if (!block) continue;
    includedIndices.push(index);
    if (render().length > maxChars) {
      includedIndices.pop();
      omittedIndices.push(index);
    }
  }
  let notice = "";
  if (omittedIndices.length > 0) {
    const omissionNotice = () => `[Đã bỏ ${omittedIndices.length} khối bằng chứng vượt ngân sách; cần truy xuất thêm nếu chưa đủ nguồn.]`;
    notice = omissionNotice();
    while (includedIndices.length > 0 && render(notice).length > maxChars) {
      omittedIndices.push(includedIndices.pop()!);
      notice = omissionNotice();
    }
  }
  const text = render(notice);
  return { text: text.length <= maxChars ? text : "", includedIndices, omittedIndices, notice: text.length <= maxChars ? notice : "" };
}
