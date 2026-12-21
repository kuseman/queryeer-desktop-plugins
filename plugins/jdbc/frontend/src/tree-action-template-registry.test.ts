import { describe, expect, it, vi } from "vitest";
import { createJdbcTreeActionRegistry, listTreeActionTemplates, subscribeTreeActionTemplates } from "./tree-action-template-registry";

let counter = 0;
function uniqueId(prefix: string): string {
  counter += 1;
  return `${prefix}.${counter}`;
}

describe("the JDBC engine's tree action templates", () => {
  it("disposing removes the template and notifies, unless a later registration replaced it", () => {
    const registry = createJdbcTreeActionRegistry();
    const listener = vi.fn();
    const unsubscribe = subscribeTreeActionTemplates(listener);
    const id = uniqueId("test.tree");
    const template = (query: string) => ({
      id,
      title: id,
      action: { label: "Top 100", when: "true", query, mode: "execute" as const, outputTarget: "output" as const }
    });

    const first = registry.registerTemplate(template("SELECT 1"));
    const second = registry.registerTemplate(template("SELECT 2"));
    first.dispose();
    expect(listTreeActionTemplates().find((t) => t.id === id)?.action.query).toBe("SELECT 2");

    second.dispose();
    second.dispose();
    expect(listTreeActionTemplates().map((t) => t.id)).not.toContain(id);
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
  });
});
