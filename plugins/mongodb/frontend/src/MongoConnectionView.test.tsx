// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { connectionFingerprint } from "./connections.js";
import { CONNECTIONS_SETTING_ID } from "./constants.js";
import { fakeBackendInvoke } from "./fakeMetadata.js";
import { MongoConnectionView } from "./MongoConnectionView.js";
import { clearMetadata } from "./mongoMetadata.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const file = { fileId: "f1", engineBinding: { engineId: "mongodb", connectionId: "c1" } } as unknown as FileEntity;
const invoke = vi.fn(fakeBackendInvoke({ shop: { orders: {} } }));
const context = {
  settings: { getValue: (id: string) => (id === CONNECTIONS_SETTING_ID ? [{ connectionId: "c1", hosts: "localhost" }] : undefined), subscribe: () => ({ dispose() {} }) },
  files: { getFile: () => file, getEditorState: () => undefined, subscribe: () => ({ dispose() {} }) },
  backend: { invoke },
  queryEngines: { invoke: async () => ({}) }
} as unknown as PluginContext;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  clearMetadata();
  invoke.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});
// Reads of the root: databases and their collections, crawled on the first read
const databaseLoads = () => invoke.mock.calls.filter(([action, payload]) => action === "metadata.snapshot" && (payload as { path: string[] }).path.length === 0).length;

describe("MongoConnectionView", () => {
  it("reads the databases again after what was read is cleared, e.g. when connection details change", async () => {
    await act(async () => {
      root.render(<MongoConnectionView context={context} file={file} />);
    });
    await settle();
    expect(databaseLoads()).toBe(1);
    expect(container.textContent).not.toContain("Loading databases");

    await act(async () => {
      clearMetadata();
    });
    await settle();
    expect(databaseLoads()).toBe(2);
    expect(container.textContent).not.toContain("Loading databases");
  });
});

describe("connectionFingerprint", () => {
  it("ignores title and color, which do not change where the connection goes", () => {
    const base = { connectionId: "c1", hosts: "localhost:27017" };
    expect(connectionFingerprint([{ ...base, title: "Prod", color: "#ff0000" }])).toBe(connectionFingerprint([base]));
    expect(connectionFingerprint([{ ...base, hosts: "other:27017" }])).not.toBe(connectionFingerprint([base]));
    expect(connectionFingerprint([{ ...base, defaultDatabase: "shop" }])).not.toBe(connectionFingerprint([base]));
  });
});
