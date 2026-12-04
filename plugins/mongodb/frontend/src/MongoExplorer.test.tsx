// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { ACTION_COLLECTION_COUNTS } from "./constants.js";
import { fakeBackendInvoke } from "./fakeMetadata.js";
import { MongoExplorer } from "./MongoExplorer.js";
import { clearMetadata } from "./mongoMetadata.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const context = {
  backend: {
    invoke: fakeBackendInvoke({
      shop: {
        orders: {
          attributes: { validator: "{\"$jsonSchema\": {}}", validationLevel: "strict", validationAction: "warn" },
          fields: [
            { name: "_id", types: ["objectId"] },
            { name: "payload", types: ["object"], children: [{ name: "orderId", types: ["int"], presence: 67 }] },
            { name: "scores", types: ["object"], dynamicKeys: { keyCount: 250, types: ["int"] } }
          ],
          indexes: [{ name: "_id_", key: "{\"_id\": 1}" }]
        },
        "system.profile": {}
      }
    })
  },
  // Counts are read live, not from the cache
  queryEngines: { invoke: async ({ action }: { action: string }) => (action === ACTION_COLLECTION_COUNTS ? { orders: 3, "system.profile": 10 } : undefined) }
} as unknown as PluginContext;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  clearMetadata();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function click(label: string): Promise<void> {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button, `button "${label}"`).not.toBeNull();
  await act(async () => {
    button!.click();
  });
}

describe("MongoExplorer", () => {
  it("expands a collection into Fields and Indexes folders", async () => {
    await act(async () => {
      root.render(<MongoExplorer context={context} connectionId="c1" databases={["shop"]} />);
    });

    await click("Expand shop");
    expect(container.textContent).toContain("orders");

    await click("Expand orders");
    expect(container.textContent).toContain("Fields");
    expect(container.textContent).toContain("Indexes");

    await click("Expand fields");
    await click("Expand indexes");
    expect(container.textContent).toContain("objectId");
    expect(container.textContent).toContain("_id_");
    expect(container.textContent).toContain("Validator");
    expect(container.textContent).toContain("warn");

    // Embedded fields sit under their parent, labelled by their own key
    expect(container.textContent).not.toContain("orderId");
    await click("Expand payload");
    const child = Array.from(container.querySelectorAll(".qmongo-tree-label")).find((label) => label.textContent === "orderId");
    expect(child).toBeDefined();
    expect(child!.closest(".qmongo-tree-row")!.getAttribute("title")).toContain("payload.orderId: int (in 67% of 3 sampled documents)");
    expect(container.querySelector('.qmongo-tree-count[title="3 documents (estimate)"]'), "the live count").not.toBeNull();

    // Keys that look like data are only counted
    await click("Expand scores");
    expect(container.textContent).toContain("250 keys");
  });

  it("offers Stats on a database, and Slowest queries when system.profile exists", async () => {
    await act(async () => {
      root.render(<MongoExplorer context={context} connectionId="c2" databases={["shop"]} />);
    });
    await click("Expand shop");

    const dbActions = container.querySelector<HTMLButtonElement>('button[title="Actions"]');
    await act(async () => {
      dbActions!.click();
    });
    const items = Array.from(container.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent);
    expect(items).toEqual(["Stats", "Slowest queries"]);
  });
});
