// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { ConnectWelcome } from "./ConnectWelcome.js";
import { CONNECTIONS_SETTING_ID } from "./constants.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Settings with the connections list in `value`, telling subscribers when `change` is called. */
function fakeSettings(value: unknown[]) {
  const listeners = new Set<() => void>();
  const settings = {
    getValue: vi.fn((id: string) => (id === CONNECTIONS_SETTING_ID ? value : undefined)),
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    }),
    open: vi.fn()
  };
  const change = (next: unknown[]) => {
    value = next;
    listeners.forEach((listener) => listener());
  };
  return { context: { settings } as unknown as Pick<PluginContext, "settings">, settings, change, listeners };
}

describe("ConnectWelcome", () => {
  it("offers to add a connection while there is none, and opens the connection settings", () => {
    const { context, settings } = fakeSettings([]);
    act(() => root.render(<ConnectWelcome context={context} />));

    const button = container.querySelector("button.welcome-link");
    expect(button?.textContent).toBe("Add an Elasticsearch Connection...");
    act(() => (button as HTMLButtonElement).click());
    expect(settings.open).toHaveBeenCalledWith(CONNECTIONS_SETTING_ID);
  });

  it("goes once a connection is added, and stops listening when it goes away", () => {
    const { context, change, listeners } = fakeSettings([]);
    act(() => root.render(<ConnectWelcome context={context} />));

    act(() => change([{ connectionId: "c1", endpoint: "http://localhost:9200" }]));
    expect(container.innerHTML).toBe("");

    act(() => root.unmount());
    expect(listeners.size).toBe(0);
    root = createRoot(container);
  });

  it("shows nothing when there are connections already", () => {
    const { context } = fakeSettings([{ connectionId: "c1", endpoint: "http://localhost:9200" }]);
    act(() => root.render(<ConnectWelcome context={context} />));

    expect(container.innerHTML).toBe("");
  });
});
