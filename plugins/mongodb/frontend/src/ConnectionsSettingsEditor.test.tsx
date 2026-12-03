// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { SecretRefValue } from "@queryeer/api/security/Security";
import { ConnectionsSettingsEditor } from "./ConnectionsSettingsEditor.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The host's list editor shows the selected row's details; the persistence hook saves at once
const components = {
  CollectionSettingsListEditor: ({ selectedId, renderDetails }: { selectedId?: string; renderDetails: (id: string | undefined) => ReactNode }) => <div>{renderDetails(selectedId)}</div>,
  PasswordFieldInput: ({ valueRef }: { valueRef?: SecretRefValue }) => <span className="password">{valueRef?.secretRef ?? ""}</span>,
  useCollectionSettingsPersistence: ({ persist }: { persist: (rows: unknown[]) => void }) => ({ persistNow: persist, persistDebounced: persist })
} as unknown as PluginContext["components"];

const URI = "mongodb://app:s3cr%3At@db1:27017/shop";

let container: HTMLDivElement;
let root: Root;
let setValue: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setValue = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (storeSecret?: (plaintext: string) => Promise<SecretRefValue>) =>
  act(() => {
    root.render(
      <ConnectionsSettingsEditor
        value={[{ connectionId: "c1", hosts: "localhost:27017" }]}
        readonly={false}
        setValue={setValue}
        components={components}
        testConnection={async () => ({ ok: true, version: "8.0" })}
        copySecrets={async (value) => value}
        storeSecret={storeSecret}
      />
    );
  });

/** Types the string into "Fill from connection string" and presses Enter. */
const fill = async (uri: string) => {
  const input = container.querySelector<HTMLInputElement>("#qmongo-uri")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, uri);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const saved = () => (setValue.mock.calls.at(-1)![0] as Array<Record<string, unknown>>)[0];
const notice = () => container.querySelector("[role=status]")?.textContent ?? "";

describe("Fill from connection string", () => {
  it("stores the pasted password in the vault and puts its reference in Password", async () => {
    const storeSecret = vi.fn(async () => ({ secretRef: "ref-1" }));
    render(storeSecret);
    await fill(URI);
    expect(storeSecret).toHaveBeenCalledWith("s3cr:t");
    expect(saved()).toMatchObject({ hosts: "db1:27017", username: "app", defaultDatabase: "shop", password: { secretRef: "ref-1" } });
    expect(container.querySelector(".password")?.textContent).toBe("ref-1");
    expect(notice()).toContain("password included");
  });

  it("fills the other fields when the vault isn't unlocked", async () => {
    render(async () => {
      throw new Error("The vault is locked");
    });
    await fill(URI);
    expect(saved()).toMatchObject({ hosts: "db1:27017", username: "app" });
    expect(saved().password).toBeUndefined();
    expect(notice()).toContain("Type it into Password");
  });

  it("asks for the password to be typed on a Queryeer without storeSecret", async () => {
    render(undefined);
    await fill(URI);
    expect(saved()).toMatchObject({ hosts: "db1:27017", username: "app" });
    expect(saved().password).toBeUndefined();
    expect(notice()).toContain("can't store it in the vault");
  });
});
