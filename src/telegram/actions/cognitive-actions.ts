import type { AiAction } from "../../ai/action-schema.js";
import { checkFailureBoundaryWarnings } from "../../ai/cognitive-rag.js";
import {
  executeUniversalAlgorithm,
  type DecisionOptionInput,
} from "../../ai/universal-compute.js";
import { embedCognitiveAssetAllAspects } from "../../storage/cognitive-asset-store.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export type CognitiveAction = Extract<
  AiAction,
  {
    type:
      | "search_cognitive_assets"
      | "enrich_cognitive_asset"
      | "adapt_and_apply_asset"
      | "recombine_assets"
      | "run_decision_algorithm";
  }
>;

export async function handleCognitiveAction(
  action: CognitiveAction,
  execCtx: ActionExecutionContext,
  deps: ActionHandlerDeps,
  state: ActionMutableState,
): Promise<void> {
  const { lines, observations } = state;

  if (!deps.cognitiveStore) {
    observations.push({
      tool: action.type,
      output: "Cognitive Asset Store (v13) chưa được kích hoạt.",
    });
    return;
  }

  switch (action.type) {
    case "search_cognitive_assets": {
      const qVec = deps.embedder
        ? await deps.embedder.embed(action.query).catch(() => null)
        : null;
      const hits = deps.cognitiveStore.searchHybrid(execCtx.chatId, action.query, {
        queryVector: qVec,
        assetTypes: action.assetType ? [action.assetType] : undefined,
        domain: action.domain,
        includeGlobalVault: true,
        limit: action.limit ?? 5,
      });

      if (hits.length === 0) {
        observations.push({
          tool: "search_cognitive_assets",
          output: `Không tìm thấy tài sản tri thức nào khớp với "${action.query}".`,
        });
        return;
      }

      const outLines = [
        `🧠 Tìm thấy ${hits.length} tài sản tri thức khớp với "${action.query}":`,
        ...hits.map((h) => {
          const a = h.asset;
          const linksStr =
            h.neighbors.length > 0
              ? ` | Liên kết: ${h.neighbors.slice(0, 3).map((l) => `${l.relation}→${l.fromId === a.id ? l.toId : l.fromId}`).join(", ")}`
              : "";
          return [
            `• [${a.id}] (${a.scope.toUpperCase()} | ${a.assetType} v${a.version} | ${a.lifecycle} | fit=${a.fitnessScore}) ${a.title}`,
            `  - Cơ chế: ${a.coreMechanism.slice(0, 240)}`,
            ...(a.domainRules.length > 0 ? [`  - Quy tắc: ${a.domainRules.slice(0, 2).join(" ; ")}`] : []),
            ...(a.customizableParams.length > 0
              ? [`  - Biến tùy biến: ${a.customizableParams.map((p) => p.name).join(", ")}`]
              : []),
            ...(a.failureBoundaries.length > 0
              ? [`  - Biên thất bại: ${a.failureBoundaries[0]}`]
              : []),
            ...(a.executableDsl ? [`  - ⚡ Có giải thuật CPU thực thi được (${String(a.executableDsl.mode ?? "dsl")})`] : []),
            ...(linksStr ? [`  ${linksStr}`] : []),
          ].join("\n");
        }),
      ];
      observations.push({ tool: "search_cognitive_assets", output: outLines.join("\n") });
      return;
    }

    case "enrich_cognitive_asset": {
      const target: number | "vault" = action.assetId.startsWith("vlt_") ? "vault" : execCtx.chatId;
      if (target === "vault" && !state.isAdmin) {
        lines.push("⛔ Chỉ Admin/Owner mới được làm giàu trực tiếp tài sản trong Global Vault.");
        return;
      }
      const updated = deps.cognitiveStore.enrichAsset(target, action.assetId, {
        coreMechanismAppend: action.coreMechanismAppend,
        addRules: action.addRules,
        addThinkingSteps: action.addThinkingSteps,
        addParams: action.addParams,
        addFailureBoundaries: action.addFailureBoundaries,
        executableDsl: action.executableDsl,
        note: action.note ?? `Làm giàu theo yêu cầu của ${execCtx.displayName}`,
        source: execCtx.displayName,
      });
      if (!updated) {
        observations.push({
          tool: "enrich_cognitive_asset",
          output: `Không tìm thấy tài sản mã "${action.assetId}" để làm giàu.`,
        });
        return;
      }
      if (deps.embedder) {
        await embedCognitiveAssetAllAspects(deps.cognitiveStore, deps.embedder, target, updated);
      }
      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:enrich_cognitive_asset",
        target: `${updated.id}:v${updated.version}`,
        status: "allowed",
      });
      observations.push({
        tool: "enrich_cognitive_asset",
        output: `✨ Đã làm giàu tài sản [${updated.id}] "${updated.title}" lên phiên bản v${updated.version} (hiện có ${updated.domainRules.length} quy tắc, ${updated.thinkingSteps.length} bước tư duy, ${updated.failureBoundaries.length} biên thất bại).`,
      });
      return;
    }

    case "adapt_and_apply_asset": {
      const asset = deps.cognitiveStore.findAssetAcrossScopes(execCtx.chatId, action.assetId);
      if (!asset) {
        observations.push({ tool: "adapt_and_apply_asset", status: "failed", appliedCognitiveAssetIds: [],
          output: `Tài sản "${action.assetId}" không có nguồn/version còn hiệu lực; cần kiểm tra lại trước khi dùng.` });
        await deps.audit.log({ chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
          action: "ai:adapt_and_apply_asset", target: action.assetId, status: "denied", detail: "asset_or_lineage_unavailable" });
        return;
      }

      // Mandatory Inversion Check: evaluate explicit failure boundaries BEFORE transferring!
      const boundaryWarnings = checkFailureBoundaryWarnings(asset, action.newContext);
      let applicationSucceeded = boundaryWarnings.length === 0;

      const sections: string[] = [
        `=== VẬN DỤNG & TÙY BIẾN TÀI SẢN [${asset.id}] "${asset.title}" (v${asset.version} | ${asset.assetType}) ===`,
        `• Bối cảnh bài toán mới: ${action.newContext}`,
        `• Cơ chế cốt lõi chuyển giao: ${asset.coreMechanism}`,
        ...(asset.domainRules.length > 0
          ? [`• Quy tắc bất biến cần tuân thủ:\n  - ${asset.domainRules.join("\n  - ")}`]
          : []),
        ...(asset.thinkingSteps.length > 0
          ? [`• Khung tư duy áp dụng:\n  - ${asset.thinkingSteps.join("\n  - ")}`]
          : []),
      ];

      if (action.customParams && Object.keys(action.customParams).length > 0) {
        sections.push(`• Tham số đã tùy biến: ${JSON.stringify(action.customParams)}`);
      }

      if (boundaryWarnings.length > 0) {
        sections.push(
          `• ⚠️ CẢNH BÁO BIÊN THẤT BẠI (KHÔNG ÁP DỤNG MÁY MÓC):`,
          ...boundaryWarnings.map((w) => `  - ${w}`),
        );
      } else if (asset.failureBoundaries.length > 0) {
        sections.push(`• Biên thất bại đã kiểm tra (không xung đột trực tiếp): ${asset.failureBoundaries.join(" | ")}`);
      }

      // Real CPU execution if this asset carries an Executable Algorithm DSL!
      if (asset.executableDsl) {
        try {
          const mergedDsl = {
            ...asset.executableDsl,
            ...(action.dslOverrides ?? {}),
          };
          // v15.1 Fix [H-2]: Read live observations from v14 DynamicDomainRegistry FIRST (shared + private stores)
          // and normalize `primaryNumericField -> value`, falling back to legacy `analyticsDb` if needed.
          let obsSeries;
          if (mergedDsl.mode === "number_pool" || mergedDsl.mode === "numeric_series") {
            const entityKey =
              typeof action.customParams?.entityKey === "string" && action.customParams.entityKey.trim()
                ? action.customParams.entityKey.trim()
                : "default";
            const manifest = deps.domainRegistry?.getDomain(execCtx.chatId, asset.domain) ?? null;
            if (deps.domainRegistry && manifest) {
              const rawSeries = deps.domainRegistry.getSeries(execCtx.chatId, manifest, entityKey, 90);
              const pField = manifest.metricSchema.primaryNumericField;
              obsSeries = pField
                ? rawSeries.map((row) =>
                    row.metrics.value === undefined && row.metrics[pField] !== undefined
                      ? { ...row, metrics: { ...row.metrics, value: Number(row.metrics[pField]) } }
                      : row,
                  )
                : rawSeries;
            }
            if ((!obsSeries || obsSeries.length === 0) && deps.analyticsDb) {
              obsSeries = deps.analyticsDb.getSeries(execCtx.chatId, asset.domain, entityKey, 90);
            }
          }
          const execRes = executeUniversalAlgorithm(mergedDsl, {
            options: action.options as DecisionOptionInput[] | undefined,
            facts: action.facts,
            observations: obsSeries,
          });
          sections.push(`• ⚡ KẾT QUẢ CHẠY GIẢI THUẬT CPU THẬT (${execRes.mode}):\n${execRes.summary}`);
        } catch (err) {
          applicationSucceeded = false;
          sections.push(
            `• ⚠️ Giải thuật gắn kèm chưa đủ dữ liệu đầu vào để chạy CPU (${err instanceof Error ? err.message : String(err)}).`,
          );
        }
      }

      if (applicationSucceeded) deps.cognitiveStore.recordOutcome(execCtx.chatId, [asset.id], "applied");
      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:adapt_and_apply_asset",
        target: asset.id,
        status: "allowed",
        detail: `boundaryWarnings=${boundaryWarnings.length} hasDsl=${Boolean(asset.executableDsl)}`,
      });

      observations.push({ tool: "adapt_and_apply_asset", status: applicationSucceeded ? "success" : "partial",
        appliedCognitiveAssetIds: applicationSucceeded ? [asset.id] : [], output: sections.join("\n") });
      return;
    }

    case "recombine_assets": {
      const created = deps.cognitiveStore.recombineAssets(execCtx.chatId, {
        parentIds: action.parentIds,
        title: action.title,
        assetType: action.assetType ?? "playbook",
        domain: action.domain ?? "general",
        problemArchetype: action.problemArchetype,
        coreMechanism: action.coreMechanism,
        domainRules: action.domainRules,
        thinkingSteps: action.thinkingSteps,
        customizableParams: action.customizableParams,
        failureBoundaries: action.failureBoundaries,
        executableDsl: action.executableDsl,
        createdBy: execCtx.displayName,
      });

      if (!created) {
        observations.push({
          tool: "recombine_assets",
          output: "Cần ít nhất 2 mã tài sản hợp lệ hiện có để lai ghép thành tài sản mới.",
        });
        return;
      }

      if (deps.embedder) {
        await embedCognitiveAssetAllAspects(deps.cognitiveStore, deps.embedder, execCtx.chatId, created);
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:recombine_assets",
        target: `${created.id}<-[${action.parentIds.join(",")}]`,
        status: "allowed",
      });

      observations.push({
        tool: "recombine_assets",
        output: `🧬 Đã lai ghép thành công tài sản mới [${created.id}] "${created.title}" từ phả hệ [${created.parentIds.join(", ")}] (kế thừa ${created.domainRules.length} quy tắc, ${created.thinkingSteps.length} bước tư duy, ${created.failureBoundaries.length} biên thất bại).`,
      });
      return;
    }

    case "run_decision_algorithm": {
      const execRes = executeUniversalAlgorithm(action.dsl, {
        options: action.options as DecisionOptionInput[] | undefined,
        facts: action.facts,
      });

      let savedNote = "";
      if (action.saveAsTitle) {
        const saved = deps.cognitiveStore.upsertAsset(execCtx.chatId, {
          assetType: "algorithm",
          domain: action.domain ?? "general",
          problemArchetype: action.problemArchetype ?? action.saveAsTitle,
          title: action.saveAsTitle,
          coreMechanism: `Giải thuật ${execRes.mode} chạy tất định trên CPU độc lập model.`,
          domainRules: action.domainRules ?? ["Chấm điểm và phân loại bằng phép tính CPU tất định, kiểm tra biên độ nhạy trước khi chốt."],
          thinkingSteps: [
            "1. Chuẩn hóa tiêu chí/biến đầu vào theo schema JSON",
            "2. Chạy giải thuật CPU tất định",
            "3. Đối chiếu biên độ nhạy và điều kiện ngoại lệ",
          ],
          failureBoundaries: action.failureBoundaries ?? [
            "Trọng số hoặc ngưỡng quy tắc chủ quan có thể làm lệch kết quả nếu không kiểm tra độ nhạy.",
          ],
          executableDsl: action.dsl,
          lifecycle: "active",
          createdBy: execCtx.displayName,
        });
        if (saved.asset) {
          if (deps.embedder) {
            await embedCognitiveAssetAllAspects(deps.cognitiveStore, deps.embedder, execCtx.chatId, saved.asset);
          }
          savedNote = `\n💾 Đã lưu thành tài sản giải thuật tái sử dụng [${saved.asset.id}] "${saved.asset.title}" (lần sau có thể gọi lại và chỉnh tham số ngay).`;
        }
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:run_decision_algorithm",
        target: execRes.mode,
        status: "allowed",
      });

      observations.push({
        tool: "run_decision_algorithm",
        output: `${execRes.summary}${savedNote}`,
      });
      return;
    }
  }
}
