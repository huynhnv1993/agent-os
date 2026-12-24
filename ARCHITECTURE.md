# Kiến trúc Hệ thống — Cục Súc Local Telegram AI Agent OS (v17.0)

**Bổ sung Spec 013 — kho tài khoản:** kết nối MTProto hiện có → `TelegramAccountArchiveSource` → `AccountArchiveService` → `AccountArchiveStore`. Kho `.bot/account-archive/<account>/<chat>` tách khỏi `.bot/groups` và không đi vào RAG, profile learning hoặc external AI. Archive có opt-in, writer lock, live new/edit/delete, history/catch-up độc lập, media streaming và báo cáo coverage cục bộ. [Thiết kế](specs/013-account-group-archive/plan.md), [vận hành và giới hạn](specs/013-account-group-archive/operations.md). Chưa deploy mã mới; bot đã chạy lại bằng image cũ theo [startup evidence](specs/004-temporary-group-disable/startup-2026-12-15.json), nên các dòng “bot dừng” trong mốc lịch sử dưới đây không mô tả lần khởi chạy đó.

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](specs/012-intelligence-and-learning/code-wave14.md).

**Lịch sử đợt 13:** transport HTTP/HTTPS pin DNS theo hop, giữ Host/TLS và cap sau giải nén; pipeline kiểm freshness của cognitive snapshot trước side effects/delivery và bổ sung source accounting theo URL/excerpt. [Thiết kế và bằng chứng](specs/012-intelligence-and-learning/code-wave13.md). **22/33 task hoàn tất cục bộ, 11 task mở.** Persistence không đổi.

**Lịch sử đợt 12:** [Write boundaries và version guards](specs/012-intelligence-and-learning/code-wave12.md): xóa rule kiểm role + intent + scope ở executor; shared observation gate dùng role hoặc collector identity từ server; kiểm version/lifecycle trước lưu embedding và promotion. T004/T006 hoàn tất, **21/33 task**; T007/T021 còn mở. Không đổi persistence.

**Lịch sử đợt 11:** [Canonical containment, provenance, entity-scoped evaluation và download deadline](specs/012-intelligence-and-learning/code-wave11.md) đã có regression; **19/33 task** hoàn tất. Gate auth/persistence/model/transport/release còn mở.

> **Phiên bản tài liệu:** `v17.0` — hỗ trợ chạy nguyên bản Windows lẫn **Docker Container**, **3 chế độ AI Provider** (`gemini` CLI OAuth mount, `openai-compatible` / `gemini-api`, `agy-bridge`), **Headless Observe CLI**, phân trang đồng bộ toàn bộ lịch sử nhóm (`/sync all`) và tải media (`/mediadl`).
> **Mục tiêu:** Tổng quan luồng dữ liệu, ranh giới tầng, lưu trữ và vận hành. Các con số benchmark lịch sử bên dưới không phải xác nhận runtime hiện tại.
>
> **Cập nhật 15/12/2026:** trí tuệ, hiểu người, tương tác và học từ kho tri thức là ưu tiên sản phẩm cao nhất. [Báo cáo hợp nhất](docs/architecture/2026-12-15-system-review.md) ghi F1–F7/R1–R5; [Spec 012 plan](specs/012-intelligence-and-learning/plan.md), [tasks](specs/012-intelligence-and-learning/tasks.md) và [evaluation](specs/012-intelligence-and-learning/evaluation.md) là lộ trình hiện hành; tiến độ từng gói được cập nhật bên dưới. Năm loại memory logic trong kế hoạch ánh xạ vào store hiện có; không thay mô tả storage bên dưới thành năm database mới. Constitution đã cập nhật theo D1; credentials/runtime của từng bridge vẫn cần kiểm chứng trước release.

---

## 1. Triết lý Kiến trúc Cốt lõi

**Trạng thái triển khai mới nhất:** Spec 012 hoàn thành cục bộ **22/33 task**, bao gồm WP-01/WP-02, WP-07, T015/T016/T017/T019/T020/T023/T027; xem [verification](specs/012-intelligence-and-learning/verification.md). Task context, preference precedence, admission theo nguồn/outcome, capability theo operation, RAG whole-unit packing và loading reservations đã có regression. [History evidence](specs/012-intelligence-and-learning/history-evidence.md) bổ sung lọc/mở transcript với scope, source hash và byte cap; T024 còn mở vì artifact-content resolution/runtime acceptance. Đợt 14 bổ sung persistence additive theo D2; không deploy hoặc bật lại bot. Model/transfer/human gates chưa nghiệm thu. T028 bổ sung timing từ lúc nhận lượt, queue/phase percentiles và thiết kế deadline/cancellation; 66/66 scoped tests, typecheck/build đạt. Chính sách queue mới chưa bật. Đợt 9 thêm tầng đánh giá offline độc lập với runtime bot: [corpus/hash/export và blind comparison](specs/012-intelligence-and-learning/evaluation-tooling.md), 120 tình huống synthetic 80/40; model smoke đợt 14 đã chạy, human review còn mở hoặc bằng chứng transfer độc lập. Đợt 10 thêm lifecycle/version checks ở RAG selection/use/feedback và direct adaptation, không đổi persistence; [119 scoped tests và ablation component](specs/012-intelligence-and-learning/learning-transfer.md) đạt.

1. **Local-First & Scoped Storage:** Runtime hỗ trợ Windows/Docker, SQLite WAL/FTS5 và ONNX CPU; các provider inference có thể ở ngoài máy. Mỗi nhóm có thư mục và `memory.sqlite` riêng, đồng thời hệ thống có shared/global stores. F3 đã tái hiện shared write thiếu gate; tách thư mục không tự chứng minh cách ly toàn bộ dữ liệu.
2. **Model-Agnostic Brain (Model chỉ là Base tư duy):** Tri thức, giải thuật, luật tiên quyết, đồ thị thực thể và bộ nhớ dài hạn nằm hoàn toàn trong hạ tầng lưu trữ & compute cục bộ (SQLite + JSONL + AST CPU), không bị khóa vào bất kỳ nhà cung cấp LLM nào (`agy`, `gemini`, `codex`, `claude`, `openai-compatible proxy`).
3. **Zero-Eval Deterministic Compute:** Mọi tính toán định lượng, ma trận quyết định, cây luật (`rule_decision_tree`), chuỗi công thức (`formula_pipeline`) và Walk-Forward Backtest chạy trực tiếp trên CPU qua parser AST an toàn (<1ms, 0 `eval()`).
4. **Outcome-Aware Learning (đang hoàn thiện):** Hệ thống có turn traces, causal diagnosis và verifier. Đường feedback hội thoại hiện dùng `applyPatches:false`; không mô tả là tự sửa policy. Final synthesis còn bypass verifier (F4), admission/lifecycle còn nhầm attempted/included với evidence (F6); WP-04/WP-07 đóng các khoảng này. Chưa có số đo chứng minh verifier tốn 0ms.
5. **Defense-in-Depth & Self-Healing Operations:** Khóa PID đơn tiến trình, Sandbox filesystem chống symlink escape, tường lửa chống Memory Poisoning, bảo vệ sinh trắc học khuôn mặt (Consent Gate), Watchdog Heartbeat 30s + sao lưu SQLite nguyên tử `VACUUM INTO`.

---

## 2. Sơ đồ Tổng thể Hệ thống (C4 Container View)

```mermaid
flowchart TB
  subgraph External["Hệ sinh thái Bên ngoài"]
    TG["Telegram Bot API (grammY Long Polling)"]
    MTP["Telegram MTProto (GramJS Read-Only Observer)"]
    WEB["Internet / Yahoo Finance / RSS / Public APIs"]
    LLM["AI Providers (AGY ACP Pool / Gemini / Codex / Claude / Fast Proxy)"]
  end

  subgraph Runtime["Tiến trình Node.js 24 — Cục Súc Agent OS (Single-Instance PID Lock)"]
    ROUTER["Telegram Layer (src/telegram)\nRouter, Commands, Media Ingest, Engagement Engine"]
    PIPE["AI Query Pipeline (ai-query-pipeline.ts)\nParallel Pre-Fetch -> ReAct Loop -> Pre-Flight Verifier (final gap: F4)"]
    EXEC["Action Executor (action-executor.ts)\nSerial Mutating + Concurrent Read-Only Batching (cap=3)"]

    subgraph Intelligence["Tầng Trí tuệ & Điều hướng (src/ai)"]
      ORCH["Query Rewriter Fast-Path + Tool Router + Context Budgeter + Thread Tracker"]
      COG["Cognitive OS v15 (4-Channel Graph-RAG + Auto-Compiler + Safe AST Compute)"]
      CAUSAL["Causal Engine v14 (Traces + 6-Stage Diagnosis + Pre-Flight Verifier)"]
      ML["Local CPU ONNX Coordinator (LRU cap: 2 models / 900MB)\nMiniLM 384d | PhoWhisper-small | InsightFace antelopev2"]
    end

    subgraph Security["Tầng Bảo mật & Giám sát (src/security)"]
      SEC["SandboxFs | AdminGuard | BotBridgeGuard | EgressSanitizer | PII Redactor | SafeFetch"]
      OPS["ProcessLock | ProcessWatchdog (Heartbeat 30s, RSS Guard, WAL Backup) | MetricsStore"]
    end

    subgraph Storage["Tầng Lưu trữ Bền vững (workspace/.bot/)"]
      GROUPDB["Per-Group SQLite + JSONL\nmemory.sqlite (FTS5+384d) | RULES.md | MEMORY.md | transcripts"]
      DOMDB["Dynamic Domain OS\ndomains/registry.sqlite + domains/<id>.sqlite"]
      GLOBALDB["Global Stores\nknowledge_vault.sqlite (De-ID) | faces.sqlite (Biometric)"]
      BACKUPS["Daily Atomic Backups\nbackups/YYYY-MM-DD/*.sqlite (7d retention)"]
    end
  end

  SUP["Windows Supervisor (scripts/run-supervised.ps1)\nBackoff 3s->10s->30s | Heartbeat Stall Restart >180s"]

  TG <--> ROUTER
  MTP --> ROUTER
  ROUTER --> PIPE
  PIPE <--> ORCH
  PIPE <--> COG
  PIPE <--> CAUSAL
  PIPE <--> EXEC
  PIPE <--> LLM
  EXEC --> WEB
  ORCH --> ML
  ROUTER --> ML
  PIPE --> GROUPDB
  COG --> GLOBALDB
  COG --> GROUPDB
  CAUSAL --> GROUPDB
  EXEC --> DOMDB
  OPS --> BACKUPS
  OPS -. "heartbeat.json (30s)" .-> SUP
  SUP -. "Spawn / Restart" .-> Runtime
```

---

## 3. Kiến trúc Tầng & Ranh giới Phụ thuộc (Clean Layering)

Từ phiên bản `v16.1`, đồ thị phụ thuộc được siết chặt theo hướng **1 chiều không vòng lặp** (được khóa cứng bằng automated test trong [v16-1-hardening.test.ts](tests/v16-1-hardening.test.ts)):

```mermaid
flowchart TD
  TG["src/telegram (30 files | ~15.4K LOC)\nBot Wiring, Routers, Slash Commands, Action Handlers"]
  AI["src/ai (27 files | ~9.2K LOC)\nProviders, Prompting, RAG Engines, Causal, Local ML, Safe Compute"]
  TOOLS["src/tools (3 files | ~0.9K LOC)\nWeb Fetcher, Dynamic Collector Plugins"]
  STORAGE["src/storage (26 files | ~11.8K LOC)\nSQLite Repos, Hybrid Index, Cognitive Store, Domain OS, KnowledgeStore"]
  SEC["src/security (10 files | ~2.0K LOC)\nSandboxFs, RBAC, Sanitizer, SafeFetch, ProcessLock, Watchdog"]
  SHARED["src/shared (3 files | ~0.2K LOC)\nZero-Dep Vietnamese Text/Vector Math, Hygiene Guards, DIP Interfaces"]
  CFG["src/config (1 file | ~0.2K LOC)\nZod Env Validation"]

  TG --> AI
  TG --> STORAGE
  TG --> SEC
  TG --> TOOLS
  TG --> CFG
  AI --> STORAGE
  AI --> SEC
  AI --> SHARED
  TOOLS --> STORAGE
  TOOLS --> SEC
  STORAGE --> SEC
  STORAGE --> SHARED
  SEC --> SHARED
```

### Quy tắc Kiến trúc Bắt buộc
- **`src/shared/`**: Không import bất kỳ module nào trong `src/` — chứa hàm thuần (`normalizeVietnameseSearchText`, `cosineSimilarityNormalized`, `splitIntoRagChunks`, `isBotSelfMetaKnowledge`) và interface đảo chiều phụ thuộc (`TextEmbedder`, `FaceBox`).
- **`src/security/`**: Không import ngược `src/ai`, `src/telegram` hay `src/storage` (`ProcessWatchdog` dùng interface cấu trúc `IdleEvictableCoordinator`).
- **`src/storage/`**: Các repository tách nhỏ (`decisions-repo.ts`, `member-insights-repo.ts`, `hybrid-rag-index.ts`, `cognitive-schema.ts`, `rule-audit-utils.ts`) **không** import ngược `group-memory-db.ts` (0 circular imports).
- **`src/telegram/commands.ts`**: Đóng vai trò **Composition Root** (~1,089 LOC), nối các module chuyên trách:
  - `ai-query-pipeline.ts`: lõi xử lý hội thoại AI
  - `group-message-router.ts`: định tuyến tin nhắn nhóm, ảnh, sticker, follow-up, external bot
  - `chat-control-commands.ts`: `/chatmode`, `/voice`, `/ambient`, `/mute`, `/unmute`, `/status`
  - `rule-memory-commands.ts`: `/rule`, `/myrule`, `/mem`, `/mymem`, `/groupmem`, `/summarize`
  - `media-express-commands.ts`: `/draw`, `/edit`, `/meme`, `/gif`, `/savememe`, `/express`, `/post*`
  - `face-commands.ts`, `brain-commands.ts`, `domain-commands.ts`, `diagnose-commands.ts`, `intelligence-commands.ts`, `profile-commands.ts`, `health-command.ts`, `workspace-admin-commands.ts`

---

## 4. Luồng Xử lý Hội thoại End-to-End (AI Query Pipeline)

```mermaid
sequenceDiagram
  autonumber
  participant U as Telegram User / Group
  participant R as group-message-router.ts
  participant P as ai-query-pipeline.ts
  participant RAG as Hybrid RAG + Domain OS + Cognitive Graph
  participant LLM as CliModelProvider (AGY ACP / Proxy CB)
  participant PF as Pre-Flight Verifier
  participant EX as ActionExecutor (Batch Read-Only)
  participant POST as Post-Turn Learning & Telemetry

  U->>R: Text / Voice (PhoWhisper) / Photo (FaceID)
  R->>R: Check Mute, RBAC, Wake Word / 2-Tier Engagement Engine
  R->>P: Enqueue per-chat serial lane (chatQueues)

  rect rgb(235, 245, 255)
    Note over P: Pha 1 — Parallel Pre-Fetch (Promise.all)
    P->>P: Rules + Memory + Roster + ChatHistory + Speculative 384d Embed
  end

  P->>RAG: Query Rewriter (Zero-LLM Fast-Path) -> Entity Alias Expand (Memoized)
  P->>RAG: Hybrid BM25+Cosine RRF -> Dynamic Domain Resolve -> 4-Channel Cognitive RAG
  P->>P: Select Advisory Context + Build Budgeted Prompt

  loop Configurable ReAct (default 6 tool rounds + final synthesis)
    P->>LLM: generate(prompt, tier, explicit phase + messages + allowedActions)
    LLM-->>P: JSON Envelope { reply, actions[] }
    alt Has Actions
      opt Schema requires explicit user intent
        P->>LLM: Validate current request against proposed persistent effects (no tools)
        LLM-->>P: Exact approved proposals (invalid/unavailable means denied)
      end
      P->>EX: Enforce scope + intent approval; read-only parallel (cap=3), mutations serial
      EX-->>P: Observations -> inject into next ReAct step
    else Final Draft Reply (actions=[])
      Note over P,PF: Current gap F4: final synthesis skips verifier; WP-07 closes this gap
      P->>PF: verifyBeforeSend(product invariants; phase != final)
      alt Violation Detected
        PF-->>P: Correction Prompt -> Force self-repair in next step
      else Passed
        PF-->>P: OK -> Exit Loop
      end
    end
  end

  P->>U: EgressSanitizer -> Reply (+ Auto Face-Annotation Photo if requested)

  rect rgb(245, 255, 240)
    Note over POST: Pha 3 — Closed-Loop Memory, Attribution & Learning
    P->>POST: Record Interaction + Stage Timings (MetricsStore)
    P->>POST: Record True Utilization (CognitiveRag) + Turn Trace (CausalDB)
    alt User Corrected Bot (shouldCaptureLesson)
      P->>POST: CausalEngine 6-Stage Diagnosis on PREVIOUS traceId -> Surgical Patch
    else Normal Substantive Turn
      P->>POST: CognitiveAutoCompiler (Novelty Gate -> Enrich/Create Asset + Dual-Aspect Embed)
    end
  end
```

### Tối ưu Độ trễ & Token trong Pipeline (`v16.0` + `v16.1`)

ReAct giữ nguyên hướng dẫn ban đầu và các kết quả công cụ qua từng bước. Native tool schemas được sinh từ Zod; provider chính và fallback nhận cùng phạm vi hành động. Các thao tác bộ nhớ có metadata yêu cầu ý định rõ ràng được kiểm tra ngữ nghĩa riêng trước khi ghi; khớp từ khóa hoặc nội dung lịch sử không tự cấp quyền ghi. Chi tiết và giới hạn kiểm chứng: [ReAct tool scope](specs/003-react-tool-scope/verification.md).

| Kỹ thuật | File | Tác động |
|---|---|---|
| **Query Rewrite Fast-Path** | `src/ai/query-rewriter.ts` | Heuristic có thể bỏ qua lời gọi rewrite; chưa có tỷ lệ tiết kiệm hiện hành được đo. R3 ghi nhận câu tiếp nối bị bỏ qua; WP-03 dùng effective context và kiểm chứng riêng. |
| **Parallel Pre-Fetch + Speculative Vector** | `src/telegram/ai-query-pipeline.ts` | Chạy song song đọc file rules/memory/roster/lịch sử và vector hóa 384d trong 1 `Promise.all`. |
| **EntityGraph Hash Memoization** | `src/storage/entity-graph.ts` | Lưu hash SHA-256 của `(roster + MEMORY.md)` → **0 lượt ghi SQLite** trên các lượt RAG không đổi dữ liệu. |
| **Concurrent Read-Only ReAct Batching** | `src/telegram/action-executor.ts` | Gộp tối đa 3 tool chỉ đọc (`search_history`, `web_search`, `search_cognitive_assets`, `analyze_domain`...) chạy song song `Promise.all`. |
| **Health-Aware Proxy Circuit Breaker** | `src/ai/cli-provider.ts` | Bỏ qua proxy đang mở circuit để tránh tiếp tục gọi đường lỗi; latency và thời gian hồi phục cần đo trên cấu hình thực tế, không bảo đảm 0ms. |
| **Single-Source Reflection (No Double-LLM)** | `src/telegram/ai-query-pipeline.ts` | Khi `CausalEngine` (v14) bật, tắt phản tư v12 trùng lặp → tiết kiệm 1 lượt LLM nền mỗi lần bị sửa sai. |

---

## 5. Kiến trúc Trí nhớ 4 Ngăn & Tổ chức Dữ liệu

Toàn bộ dữ liệu nằm gọn trong `SANDBOX_ROOT/.bot/` và được cách ly vật lý theo nhóm:

```text
workspace/.bot/
├── bot.lock                              # Khóa PID đơn tiến trình (v16.1)
├── heartbeat.json                        # Nhịp tim 30s cho Windows Supervisor (RSS, Lag, WAL, CB)
├── audit.jsonl                           # Nhật ký kiểm toán hành động (append-only)
├── RULES.md / MEMORY.md                  # Mẫu Rule & Memory toàn cục
├── faces.sqlite                          # Sinh trắc học khuôn mặt toàn cục (InsightFace 512d)
├── knowledge_vault.sqlite                # Kho Tri thức Toàn cục đã ẩn danh (De-ID Global Vault)
├── domains/
│   ├── registry.sqlite                   # Danh mục Lĩnh vực Động + Vector 384d định tuyến miền
│   └── <domain_id>.sqlite                # DB tách biệt cho từng lĩnh vực shared (vd: stock_vn, gold_vn, xsmb)
├── backups/
│   └── YYYY-MM-DD/*.sqlite               # Sao lưu nguyên tử WAL-safe bằng VACUUM INTO (giữ 7 ngày)
├── logs/
│   └── bot-YYYY-MM-DD.log                # Log xoay vòng 7 ngày (UTF-8) từ run-supervised.ps1
├── members/<user_id>/
│   ├── RULES.md / MEMORY.md / PROFILE.json
└── groups/<m_chat_id>/                   # Cách ly vật lý từng nhóm Telegram
    ├── memory.sqlite                     # SQLite WAL + FTS5 + 384d Vectors (Ngăn 1, 3, 4 cục bộ)
    ├── RULES.md / MEMORY.md / LONG_TERM_MEMORY.md
    ├── PROFILE.json / MUTE.json / ROSTER.json / GROUP_PULSE.json / JOBS.json / LEDGER.json
    ├── interactions-YYYY-MM.jsonl        # Nhật ký Q&A + tin tín hiệu cao (exportable)
    ├── transcript-YYYY-MM-DD.jsonl       # Log hội thoại hằng ngày
    └── exports/                          # Xuất dữ liệu / Obsidian MD / SKILL.md
```

### Quan hệ Thực thể Cốt lõi trong SQLite (4 Ngăn Trí nhớ)

```mermaid
erDiagram
  INTERACTIONS ||--o{ RAG_EMBEDDINGS : "384d vector"
  KNOWLEDGE_ITEMS ||--o{ RAG_EMBEDDINGS : "bi-temporal supersede"
  GROUP_DECISIONS ||--o{ RAG_EMBEDDINGS : "commitments"
  RAG_CHUNKS ||--o{ RAG_EMBEDDINGS : "PDF/URL/image notes"

  GROUP_ENTITIES ||--|{ GROUP_ENTITY_ALIASES : "chu tit -> @vuta19"
  MEDIA_MEMORY }o--o{ GROUP_ENTITIES : "detected member tags"

  DOMAIN_MANIFESTS ||--|{ DOMAIN_OBSERVATIONS : "per-domain isolated SQLite"
  DOMAIN_MANIFESTS ||--|{ ANALYSIS_REPORTS : "time-series delta RAG"
  DOMAIN_MANIFESTS ||--|{ PREDICTION_LEDGER : "walk-forward eval"

  TURN_TRACES ||--o{ CAUSAL_DIAGNOSES : "6-stage root cause"
  CAUSAL_DIAGNOSES ||--o{ TOOL_PRECONDITIONS : "stored preconditions; not automatic chat policy"
  CAUSAL_DIAGNOSES ||--o{ REGRESSION_CASES : "frozen replay"

  COGNITIVE_ASSETS ||--o{ COGNITIVE_LINKS : "Zettelkasten 1-hop graph"
  COGNITIVE_ASSETS ||--o{ COGNITIVE_ASPECT_EMBEDDINGS : "trigger + mechanism 384d"
  COGNITIVE_ASSETS ||--o{ COGNITIVE_ASSET_VERSIONS : "v1->v2->v3 rollback"
```

| Ngăn | Vai trò | Cơ chế truy xuất & tiến hóa |
|---|---|---|
| **Ngăn 1 — Hybrid Memory, Entity & Visual RAG** | Hội thoại Q&A, KB nhóm (Bi-Temporal), quyết định, tài liệu PDF/URL, hồ sơ thành viên, ảnh đã gửi. | FTS5 BM25 (bỏ dấu tiếng Việt) + Cosine 384d → Reciprocal Rank Fusion (RRF) + Recency Decay + Trust Tier + Entity Alias Expansion (**10/10 Recall@5, MRR 1.000**). |
| **Ngăn 2 — Dynamic Domain OS** | Kho số liệu động (chứng khoán, vàng, xổ số, KPI, cà phê... không hardcode) tách biệt mỗi domain 1 SQLite. | Định tuyến miền bằng 384d Vector + FTS5 trên `registry.sqlite`; Pluggable Collectors + Schema Validation + Walk-Forward Backtest + Delta Analysis Reports. |
| **Ngăn 3 — Causal Diagnosis** | Hộp đen `turn_traces`, chẩn đoán 6 tầng, phân biệt `epistemic` vs `aleatoric`, stored `tool_preconditions`. | Feedback hội thoại ghi chẩn đoán với `applyPatches:false`, không tự cài luật bắt buộc. Final verifier/admission còn gap F4/F6; cải tiến học có outcome thuộc WP-04/WP-07. |
| **Ngăn 4 — Living Cognitive Graph & Global Vault** | Tài sản tư duy tái sử dụng (`data`, `algorithm`, `playbook`, `idea`, `mental_model`, `wisdom`) + Giải thuật CPU AST. | 4-Channel RAG + Dual-Aspect Embedding (`trigger` + `mechanism`) + 1-Hop Graph Traversal + Contradiction Gate + True Utilization Darwinian Fitness + De-ID Promotion lên Global Vault + Export Markdown/SKILL. |

---

## 6. Kiến trúc Đa phương thức Local CPU & ML Resource Guard

Ba engine ONNX dưới đây chạy cục bộ trên CPU và được điều phối bởi [LocalMlCoordinator](src/ai/local-ml-coordinator.ts). Điều này không bao gồm LLM/provider hoặc image-edit bên ngoài. RAM là ước lượng đăng ký trong source tại review 15/12, không phải RSS đo thực tế:

| Engine | Model | RAM khai báo | Chính sách vòng đời |
|---|---|---:|---|
| **Text Embedder** (`local-embedder.ts`) | `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384d) | ~150 MB | Warm-up sau khởi động, giữ nóng cho Hybrid RAG & Cognitive Graph. |
| **Voice STT** (`local-transcriber.ts`) | `huuquyet/PhoWhisper-small` + `ffmpeg` bandpass filter | ~500 MB | Lazy-load khi nhận voice, tự giải phóng sau 10 phút idle + `voice-repair.ts` hậu kiểm chính tả. |
| **Biometric Face ID** (`local-face-id.ts`) | InsightFace `antelopev2` (`scrfd_10g` + `glintr100` ResNet100 512d) | ~400 MB | Lazy-load khi có ảnh; hỗ trợ khoanh vùng đánh số SVG+Sharp (`annotate_faces`), crop mặt, và **Consent Gate** xin phép chính chủ. |

- **Ngân sách LRU cấu hình:** **2 model / 900 MB** mặc định; eviction chọn engine idle. Đây chưa phải hard cap đã được bảo đảm: F7 tái hiện concurrent cold-load bỏ qua loading reservations; WP-08 xử lý admission/eviction/release.
- **Emergency Shedding:** Khi `ProcessWatchdog` phát hiện RSS >= 1400 MB hoặc event-loop lag >= 2000ms (3 nhịp liên tiếp), lập tức gọi `mlCoordinator.evictAllIdle()` để hạ RAM an toàn.

---

## 7. Kiến trúc Bảo mật Phòng thủ Đa lớp (Defense-in-Depth)

| Lớp bảo vệ | Module chính | Cơ chế thực thi |
|---|---|---|
| **1. Process & Polling Isolation** | `process-lock.ts` | Khóa PID `bot.lock` ngăn khởi chạy 2 tiến trình trùng gây `409 Conflict`. |
| **2. Filesystem Sandbox** | `sandbox-fs.ts` | Kiểm tra containment/realpath và vùng nội bộ; F2 còn bypass `.BOT` trên Windows, cần canonical internal containment trước phát hành đường liên quan. |
| **3. RBAC & Group Allowlist** | `admin-guard.ts` | Phân cấp 3 vai trò (`owner` / `admin` / `member`), cache quyền admin có TTL, cooldown cho member, bắt buộc bot là Admin khi publish. |
| **4. Bot-to-Bot Anti-Loop** | `bot-bridge-guard.ts` | Chặn vòng lặp vô hạn giữa các bot Telegram qua MTProto (`passive` / `reply_with_cap`, giới hạn số lượt liên tiếp + cooldown). |
| **5. SSRF & Safe Network Fetch** | `safe-fetch.ts` | Kiểm tra DNS/IP chặn private/loopback/link-local (`127.0.0.0/8`, `10/8`, `169.254/16`, `::1`), giới hạn redirect & max bytes. |
| **6. Egress & PII Redaction** | `egress-sanitizer.ts`, `pii-redactor.ts` | Quét & ẩn token, API key, đường dẫn tuyệt đối nhạy cảm trước khi trả về Telegram; ẩn `@username`/SĐT/email/thực thể nội bộ trước khi đưa lên Global Vault. |
| **7. Memory Poisoning Firewall** | `rag-trust.ts`, `shared/hygiene.ts` | Chặn prompt injection/override rules/hijack owner vào KB & Cognitive Store (7/7 test block), chặn bot ngoài ghi KB, chặn "capability echo chamber". |
| **8. Biometric Privacy Consent** | `face-consent.ts` | Chế độ `full` tự động phát hiện ảnh nhạy cảm/chế ảnh thành viên đã đăng ký mặt, nhắc nhẹ chính chủ và bắt buộc nút bấm đồng ý trước khi `/edit` hoặc `/savememe`. |

---

## 8. Vận hành, Tự phục hồi & Giám sát (SRE Operations)

- **Multi-Worker ACP Pool (`agy-provider.ts`):** Mỗi nhóm chat chạy trên lane độc lập, có warm worker sẵn sàng, tự recycle worker treo/stale và retry 1 lần.
- **Global Crash Guard (`src/index.ts`):** Bắt `unhandledRejection` và `uncaughtException`, hấp thụ lỗi mạng GramJS tạm thời (`TIMEOUT`, `ECONNRESET`, `ETIMEDOUT`) vào `MetricsStore`, chỉ shutdown an toàn (đóng toàn bộ DB + `PRAGMA wal_checkpoint(TRUNCATE)`) với lỗi chí mạng.
- **In-Process Watchdog (`process-watchdog.ts`):**
  - Ghi atomic `workspace/.bot/heartbeat.json` mỗi 30s (`pid`, `rssMb`, `eventLoopLagMs`, `walBytes`, `proxyCircuitState`, `lastBackupDate`).
  - Tự động sao lưu toàn bộ SQLite (`PASSIVE` checkpoint → `VACUUM INTO`) lúc **03:00 giờ VN** hằng ngày vào `workspace/.bot/backups/YYYY-MM-DD/` (giữ 7 ngày). Hỗ trợ chạy tức thì qua Telegram Owner `/health backup` hoặc CLI `npm run backup:now`.
- **Disk Garbage Collector (`disk-gc.ts`):** Dọn tự động `outputs/` & `uploads/` quá 7 ngày, `generated/` quá 30 ngày (hoặc gõ `/health gc`).
- **Windows Supervision (`scripts/`):**
  - `scripts/run-supervised.ps1`: PowerShell 5.1 supervisor tự restart theo backoff `3s -> 10s -> 30s`, kiểm tra `heartbeat.json` và khởi động lại nếu treo > 180s, xoay log UTF-8 7 ngày.
  - `scripts/install-autostart.ps1`: Script opt-in đăng ký/gỡ Windows Task Scheduler `CucSucLocalBot` chạy ngầm khi đăng nhập Windows.
- **Docker Containerization (`v17.0`):**
  - `Dockerfile` (`node:24-bookworm-slim` glibc + `ffmpeg` + `@google/gemini-cli` PA3 + non-root `node` user + `HEALTHCHECK` đọc `heartbeat.json`) và `docker-compose.yml` (bind mount `./workspace:/app/workspace`, cache `ml_models_cache:/home/node/.cache`, mount OAuth `~/.gemini` & `~/.codex`).
  - Hỗ trợ đầy đủ cả **PA3** (`gemini` OAuth in container), **PA1** (`openai-compatible` / `gemini-api`), và **PA2** (`agy-bridge` qua `npm run host-bridge`).
  - Headless Archiver `npm run observe` (`src/scripts/observe-only.ts`) cùng lệnh phân trang `/sync all|resume` và `/mediadl` (`src/storage/group-sync-service.ts`, lưu ra `workspace/downloads/`).
- **Observability Commands:** `/health` (RAM, WAL, Local ML LRU, Disk GC, Watchdog, Circuit Breaker, Stage Timings, Soft Errors), `/metrics`, `/ragdebug`, `/diagnose`, `/brain`, `/domain`.

---

## 9. Kiểm thử & Cổng Chất lượng (Quality Gates)

**Bảng v16.1 bên dưới là số liệu lịch sử, chưa chạy lại trong lượt hợp nhất 15/12.** Review mới có scoped suite 104/104 và suite intelligence khác 32/35, 3 lỗi kỳ vọng contract; không phải full-suite pass. Gate nâng cấp hiện hành ở [Spec 012 evaluation](specs/012-intelligence-and-learning/evaluation.md); đã tạo 120 tình huống synthetic ở đợt 9, chưa chạy model/human evaluation; tính độc lập family/nguồn còn cần review. Backup live không phải bước kiểm tra tài liệu mặc định.

| Lệnh | Mục đích | Ngưỡng chuẩn (`v16.1`) |
|---|---|---|
| `npm run typecheck` | Kiểm tra kiểu TypeScript strict (0 warning/error) | **0 lỗi** |
| `npm run build` | Biên dịch ESM ra `dist/` | **0 lỗi** |
| `npm test` | 39 bộ Vitest (Unit + Integration + E2E Pipeline + Architecture Layering Guard) | **39/39 file — 191/191 PASS** |
| `npm run eval:rag` | Golden RAG Benchmark (Hybrid + Entity + Bi-Temporal + Visual + Firewall + Hygiene) | **10/10 Recall@5 (MRR 1.000)** |
| `npm run eval:cognitive` | Cognitive OS Benchmark (4-Channel Transfer + Zero-Eval AST + Darwinian + De-ID) | **10/10 (100.0%)** |
| `npm run backup:now` | Kiểm chứng sao lưu WAL-safe toàn bộ DB live | **0 file lỗi** |

### Tài liệu & ADR Liên quan
- [README.md](README.md) — Hướng dẫn cài đặt `.env`, cấu hình `@BotFather` và danh sách lệnh cơ bản.
- [DESIGN.md](DESIGN.md) — Ghi chú thiết kế ban đầu.
- [docs/architecture/adr-001-mtproto-bot-observer.md](docs/architecture/adr-001-mtproto-bot-observer.md) — ADR kiến trúc MTProto Read-Only Observer.

## Media request contract (Spec 006)

Historical image retrieval separates depicted subjects, uploader constraints and desired output. `find_media` resolves references against the per-chat entity graph and returns eligible candidates without publication; `search_photos` is a retrieval-only legacy alias. `publish_media` validates a selected source against the current request and uses the existing face engine, crop utility, consent manager and publisher for face output. Missing or ambiguous evidence yields clarification. Source/output attempts are deduplicated per turn; structured media outcomes are distinct from operational turn success. See [Spec 006](specs/006-media-request-contract/spec.md) and its [verification](specs/006-media-request-contract/verification.md).

Face model assets are prepared in the persistent cache by a background startup operation. Conversational inference only loads already prepared assets and reports a specific readiness error if any are missing. Media outcomes include the processing stage so recognition failures are distinguishable from crop and Telegram delivery failures. Deployment verification includes model cache readiness and a no-post actual-engine replay; process health alone is insufficient evidence.
