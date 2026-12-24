import { AsyncLocalStorage } from "node:async_hooks";
import { CliModelProvider, type AiCliResult } from "./cli-provider.js";
import type { AiGenerationContext } from "./generation-context.js";

// undefined = original startup routing, null = unreadable settings. A damaged
// record must not silently send group data to a different destination.
type Route = CliModelProvider | null | undefined;

/** One shared provider handle for the bot, its workers and the owner console. */
export class LiveModelProvider extends CliModelProvider {
  private readonly scope = new AsyncLocalStorage<{ route: Route }>();
  private active: Route;

  setRoute(route: Route): void { this.active = route; }

  withCurrentRoute<T>(task: () => T): T {
    return this.scope.run({ route: this.active }, task);
  }

  private get route(): Route {
    const current = this.scope.getStore();
    return current ? current.route : this.active;
  }

  get hasOverride(): boolean { return this.route !== undefined; }
  override get providerName() { return this.route?.providerName ?? super.providerName; }
  override get primaryModel() {
    const route = this.route;
    return route === undefined ? super.primaryModel : route?.primaryModel ?? null;
  }
  override get hasFailoverProvider() { return !this.hasOverride && super.hasFailoverProvider; }
  override get failoverModelName() { return this.hasOverride ? undefined : super.failoverModelName; }
  override get hasReadOnlyModel() { return this.route !== null && (this.route?.hasReadOnlyModel ?? super.hasReadOnlyModel); }
  override getCircuitBreakerStatus() { return this.route?.getCircuitBreakerStatus() ?? super.getCircuitBreakerStatus(); }

  override async generate(prompt: string, options?: Parameters<CliModelProvider["generate"]>[1]): Promise<AiCliResult> {
    const route = this.route;
    if (route === null) throw new Error("Cấu hình model cần được kiểm tra trong trang quản trị.");
    // AGY image generation is a separate service with its own credentials.
    if (!route || options?.sessionKey?.startsWith("internal:image-")) return super.generate(prompt, options);
    return route.generate(prompt, options);
  }

  override async generateReadOnly(prompt: string, context: AiGenerationContext) {
    const route = this.route;
    if (route === null) throw new Error("Cấu hình model cần được kiểm tra trong trang quản trị.");
    return route ? route.generateReadOnly(prompt, context) : super.generateReadOnly(prompt, context);
  }
}
