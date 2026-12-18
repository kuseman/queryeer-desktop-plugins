// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { PayloadbuilderCatalogPanelProps } from "@queryeer/payloadbuilder-api";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { PAYLOADBUILDER_SERVICE } from "@queryeer/payloadbuilder-api";
import { MONGODB_CATALOG_ID, mongoCatalogContribution, registerPayloadbuilderCatalog, resolveRuntimeProperties } from "./payloadbuilderCatalog.js";
import { CONNECTIONS_SETTING_ID } from "./constants.js";
import type { MongoConnection } from "./connections.js";

const connection = (connectionId: string, enabled = true): MongoConnection => ({
  connectionId,
  hosts: "localhost:27017",
  srv: false,
  tls: false,
  tlsAllowInvalidCertificates: false,
  enabled
});

function contextWith(payloadbuilderActive: boolean) {
  const registerContribution = vi.fn(() => ({ dispose: vi.fn() }));
  const context = {
    // Core gives the service only while payloadbuilder, an optional dependency, is active
    services: { get: (key: string) => (payloadbuilderActive && key === PAYLOADBUILDER_SERVICE ? { catalogs: { registerContribution } } : undefined) },
    settings: { getValue: (id: string) => (id === CONNECTIONS_SETTING_ID ? [connection("c1")] : undefined) }
  } as unknown as PluginContext;
  return { context, registerContribution };
}

describe("registerPayloadbuilderCatalog", () => {
  it("registers the mongodb catalog when payloadbuilder is there", () => {
    const { context, registerContribution } = contextWith(true);

    expect(registerPayloadbuilderCatalog(context)).toBeDefined();
    expect(registerContribution).toHaveBeenCalledWith(expect.objectContaining({ catalogId: MONGODB_CATALOG_ID, defaultAlias: "mongo" }));
  });

  it("registers nothing without payloadbuilder", () => {
    const { context, registerContribution } = contextWith(false);

    expect(registerPayloadbuilderCatalog(context)).toBeUndefined();
    expect(registerContribution).not.toHaveBeenCalled();
  });
});

describe("the mongodb catalog's properties", () => {
  it("sends the connection only while it exists and is enabled", () => {
    const connections = [connection("c1"), connection("off", false)];

    expect(resolveRuntimeProperties({ connectionId: "c1" }, connections)).toEqual({ connectionId: "c1" });
    expect(resolveRuntimeProperties({ connectionId: "off" }, connections)).toEqual({});
    expect(resolveRuntimeProperties({ connectionId: "core-connection" }, connections)).toEqual({});
    expect(resolveRuntimeProperties({}, connections)).toEqual({});
  });

  it("stores only the connection id", () => {
    const contribution = mongoCatalogContribution(() => []);

    expect(contribution.filterPersistedProperties?.({ connectionId: "c1", other: 1 })).toEqual({ connectionId: "c1" });
  });
});

describe("the mongodb catalog's panel", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  function renderSelect(connectionId: string): HTMLSelectElement {
    const container = document.createElement("div");
    const root = createRoot(container);
    const contribution = mongoCatalogContribution(() => [connection("c1"), { ...connection("off", false), title: "Old cluster" }]);
    act(() => {
      root.render(contribution.renderPanel!({ fileId: "f1", alias: "mongo", properties: { connectionId }, setProperty: vi.fn() } as unknown as PayloadbuilderCatalogPanelProps));
    });
    const select = container.querySelector<HTMLSelectElement>("select")!;
    act(() => root.unmount());
    return select;
  }

  it("names a missing connection in words, keeps it picked, and has its id as the tooltip", () => {
    const select = renderSelect("gone");

    expect(select.value).toBe("gone");
    expect(select.title).toBe("Connection id gone");
    const option = select.querySelector<HTMLOptionElement>("option[value='gone']")!;
    expect(option.textContent).toBe("Missing connection (deleted, or from before this plugin)");
    expect(option.title).toBe("Connection id gone");
  });

  it("names a disabled connection by its title, and lists only enabled ones besides it", () => {
    const select = renderSelect("off");

    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(["Select connection", "Old cluster (disabled)", "localhost:27017"]);
  });
});
