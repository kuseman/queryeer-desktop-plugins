import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { getPayloadbuilderCatalogStore } from "./catalog-store";
import { PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY } from "./catalog-state";
import type { PayloadbuilderCatalogAliasDefinition } from "./catalog-settings";

const getConfiguredCatalogAliasesMock = vi.fn<() => PayloadbuilderCatalogAliasDefinition[]>(() => []);

vi.mock("./catalog-settings", () => ({
  getConfiguredCatalogAliases: () => getConfiguredCatalogAliasesMock()
}));

vi.mock("./catalog-contributions", () => ({
  getPayloadbuilderCatalogContribution: (catalogId: string) => {
    if (catalogId !== "elasticsearch") {
      return undefined;
    }
    return {
      catalogId: "elasticsearch",
      title: "Elasticsearch",
      defaultAlias: "es",
      allowMultiple: true,
      filterPersistedProperties: (properties: Record<string, unknown>) => ({
        connectionId: typeof properties.connectionId === "string" ? properties.connectionId : "",
        index: typeof properties.index === "string" ? properties.index : ""
      }),
      resolveRuntimeProperties: (allProperties: Record<string, unknown>) => {
        // As the Elasticsearch plugin's: an empty index isn't sent
        const { index, ...withoutIndex } = allProperties;
        const properties = index ? allProperties : withoutIndex;
        const connectionId = typeof properties.connectionId === "string" ? properties.connectionId : "";
        if (connectionId !== "cluster1") {
          return properties;
        }
        return {
          ...properties,
          endpoint: "https://localhost:9200",
          authType: "BASIC",
          authUsername: "elastic",
          authPassword: "secret"
        };
      }
    };
  }
}));

/** Queryeer's file registry, as much of it as the store uses: open, get and update files. */
function createFilesRegistry(): FilesRegistry {
  const files = new Map<string, FileEntity>();
  let nextId = 1;
  return {
    openFile: (input: { uri: string; mimeType: string }) => {
      const existing = [...files.values()].find((file) => file.uri === input.uri);
      if (existing) {
        return existing;
      }
      const file = { fileId: `file-${nextId++}`, version: 0, uri: input.uri, mimeType: input.mimeType } as FileEntity;
      files.set(file.fileId, file);
      return file;
    },
    getFile: (fileId: string) => files.get(fileId),
    updateFile: (fileId: string, update: Partial<FileEntity>) => {
      const existing = files.get(fileId);
      if (!existing) {
        return undefined;
      }
      const next = { ...existing, ...update };
      files.set(fileId, next);
      return next;
    }
  } as unknown as FilesRegistry;
}

describe("payloadbuilder catalog store", () => {
  beforeEach(() => {
    getConfiguredCatalogAliasesMock.mockReset();
    getConfiguredCatalogAliasesMock.mockReturnValue([]);

    const fileRegistry = createFilesRegistry();
    getPayloadbuilderCatalogStore().initialize(fileRegistry);
  });

  it("persists document under payloadbuilder.catalogs key per file", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true },
      { alias: "jdbc2", catalogId: "Jdbc", enabled: true }
    ]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);

    const fileOne = filesRegistry.openFile({
      uri: "untitled:file-one",
      mimeType: "application/sql"
    });
    const fileTwo = filesRegistry.openFile({
      uri: "untitled:file-two",
      mimeType: "application/sql"
    });

    store.applyEngineStatePatch(fileOne.fileId, {
      payloadbuilder: {
        catalogs: {
          jdbc1: {
            catalogId: "Jdbc",
            properties: {
              database: "appdb"
            }
          }
        }
      }
    });
    store.applyEngineStatePatch(fileTwo.fileId, {
      payloadbuilder: {
        catalogs: {
          jdbc2: {
            catalogId: "Jdbc",
            properties: {
              database: "reporting"
            }
          }
        }
      }
    });

    const persistedOne = filesRegistry.getFile(fileOne.fileId)?.persistentViewState;
    const persistedTwo = filesRegistry.getFile(fileTwo.fileId)?.persistentViewState;

    expect(persistedOne?.[PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY]).toBeDefined();
    expect(persistedTwo?.[PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY]).toBeDefined();
    expect(store.listInstances(fileOne.fileId).map((x) => x.properties)).toEqual([{ database: "appdb" }, {}]);
    expect(store.listInstances(fileTwo.fileId).map((x) => x.properties)).toEqual([{}, { database: "reporting" }]);
  });

  it("lists the aliases from settings in their order, not aliases found only in the file", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc2", catalogId: "Jdbc", title: "Reports", enabled: false },
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true }
    ]);

    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);

    const file = filesRegistry.openFile({
      uri: "untitled:file-order",
      mimeType: "application/sql"
    });

    store.applyEngineStatePatch(file.fileId, {
      payloadbuilder: {
        catalogs: {
          jdbc1: { catalogId: "Jdbc", properties: { database: "appdb" } },
          jdbc2: { catalogId: "Jdbc", properties: { database: "reporting" } },
          jdbc3: { catalogId: "Jdbc", properties: { database: "ad-hoc" } }
        }
      }
    });

    const instances = store.listInstances(file.fileId);
    expect(instances.map((x) => x.alias)).toEqual(["jdbc2", "jdbc1"]);
    expect(instances[0]?.title).toBe("Reports");
    expect(instances[0]?.enabled).toBe(false);
    expect(instances[1]?.properties).toEqual({ database: "appdb" });
  });

  it("drops an alias removed from settings, also after a restart", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true },
      { alias: "jdbc3", catalogId: "Jdbc", enabled: true }
    ]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({ uri: "untitled:file-removed-alias", mimeType: "application/plbsql" });
    store.setProperty(file.fileId, "jdbc3", "connectionId", "first");

    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc1", catalogId: "Jdbc", enabled: true }]);
    expect(store.listInstances(file.fileId).map((x) => x.alias)).toEqual(["jdbc1"]);
    store.initialize(filesRegistry);
    expect(store.listInstances(file.fileId).map((x) => x.alias)).toEqual(["jdbc1"]);
    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: { defaultCatalogAlias: undefined, catalogs: { jdbc1: { catalogId: "Jdbc", properties: {} } } }
    });
  });

  it("accepts a query's patch when the file's default alias was removed from settings", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true },
      { alias: "jdbc3", catalogId: "Jdbc", enabled: true }
    ]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({ uri: "untitled:file-removed-default", mimeType: "application/plbsql" });
    store.setDefaultCatalogAlias(file.fileId, "jdbc3");
    expect(store.getCatalogMeta(file.fileId).defaultCatalogAlias).toBe("jdbc3");

    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc1", catalogId: "Jdbc", enabled: true }]);
    expect(store.getCatalogMeta(file.fileId)).toEqual({
      enabledAliases: ["jdbc1"],
      selectedEnvironmentId: undefined,
      defaultCatalogAlias: undefined
    });
    const submittedEngineState = store.buildEngineState(file.fileId);
    const applied = store.applyEngineStatePatch(
      file.fileId,
      { payloadbuilder: { catalogs: { jdbc1: { catalogId: "Jdbc", properties: { database: "appdb" } } } } },
      submittedEngineState
    );

    expect(applied).toBe(true);
    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({ database: "appdb" });

    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true },
      { alias: "jdbc3", catalogId: "Jdbc", enabled: true }
    ]);
    expect(store.getCatalogMeta(file.fileId).defaultCatalogAlias).toBe("jdbc3");
  });

  it("keeps a file's entry while settings haven't loaded, and drops it once they show the type changed", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc3", catalogId: "elasticsearch", enabled: true }]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({ uri: "untitled:file-unloaded", mimeType: "application/plbsql" });
    store.setProperty(file.fileId, "jdbc3", "connectionId", "cluster1");

    getConfiguredCatalogAliasesMock.mockReturnValue([]);
    store.initialize(filesRegistry);
    store.setSelectedEnvironmentId(file.fileId, "prod");
    const persisted = () => (filesRegistry.getFile(file.fileId)?.persistentViewState?.[
      PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY
    ] as { instancesByAlias: Record<string, unknown> }).instancesByAlias;
    expect(persisted().jdbc3).toEqual({ catalogId: "elasticsearch", properties: { connectionId: "cluster1", index: "" } });

    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc3", catalogId: "Jdbc", enabled: true }]);
    store.setSelectedEnvironmentId(file.fileId, "dev");
    expect(persisted().jdbc3).toBeUndefined();
  });

  it("ignores a file's properties for an alias whose catalog type changed in settings", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc3", catalogId: "elasticsearch", enabled: true }]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({ uri: "untitled:file-changed-type", mimeType: "application/plbsql" });
    store.setProperty(file.fileId, "jdbc3", "connectionId", "cluster1");

    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "jdbc3", catalogId: "Jdbc", enabled: true }]);
    store.initialize(filesRegistry);
    expect(store.listInstances(file.fileId)).toEqual([
      { alias: "jdbc3", catalogId: "Jdbc", title: undefined, enabled: true, properties: {} }
    ]);

    store.setProperty(file.fileId, "jdbc3", "database", "appdb");
    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({ database: "appdb" });
    const persisted = filesRegistry.getFile(file.fileId)?.persistentViewState?.[
      PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY
    ] as { instancesByAlias: Record<string, unknown> };
    expect(persisted.instancesByAlias.jdbc3).toEqual({ catalogId: "Jdbc", properties: { database: "appdb" } });
  });

  it("builds engine state from enabled aliases only", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: false },
      { alias: "jdbc2", catalogId: "Jdbc", enabled: true }
    ]);

    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);

    const file = filesRegistry.openFile({
      uri: "untitled:file-enabled",
      mimeType: "application/sql"
    });

    store.applyEngineStatePatch(file.fileId, {
      payloadbuilder: {
        catalogs: {
          jdbc1: { catalogId: "Jdbc", properties: { database: "hidden" } },
          jdbc2: { catalogId: "Jdbc", properties: { database: "visible" } }
        }
      }
    });

    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: {
        catalogs: {
          jdbc2: {
            catalogId: "Jdbc",
            properties: { database: "visible" }
          }
        }
      }
    });

    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: false },
      { alias: "jdbc2", catalogId: "Jdbc", enabled: false }
    ]);

    expect(store.buildEngineState(file.fileId)).toBeUndefined();
  });

  it("includes valid default catalog alias in engine state", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true },
      { alias: "jdbc2", catalogId: "Jdbc", enabled: true }
    ]);

    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);

    const file = filesRegistry.openFile({
      uri: "untitled:file-default",
      mimeType: "application/sql"
    });

    store.setDefaultCatalogAlias(file.fileId, "jdbc2");
    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: {
        defaultCatalogAlias: "jdbc2",
        catalogs: {
          jdbc1: { catalogId: "Jdbc", properties: {} },
          jdbc2: { catalogId: "Jdbc", properties: {} }
        }
      }
    });
  });

  it("filters persisted viewstate but keeps runtime engine payload", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "es1", catalogId: "elasticsearch", enabled: true }
    ]);

    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);

    const file = filesRegistry.openFile({
      uri: "untitled:file-es",
      mimeType: "application/sql"
    });

    store.applyEngineStatePatch(file.fileId, {
      payloadbuilder: {
        catalogs: {
          es1: {
            catalogId: "elasticsearch",
            properties: {
              connectionId: "cluster1",
              index: "logs-*"
            }
          }
        }
      }
    });

    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({
      connectionId: "cluster1",
      index: "logs-*"
    });
    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: {
        catalogs: {
          es1: {
            catalogId: "elasticsearch",
            properties: {
              connectionId: "cluster1",
              index: "logs-*",
              authType: "BASIC",
              authUsername: "elastic",
              authPassword: "secret",
              endpoint: "https://localhost:9200"
            }
          }
        }
      }
    });

    const persisted = filesRegistry.getFile(file.fileId)?.persistentViewState?.[
      PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY
    ] as {
      instancesByAlias: Record<string, { properties: Record<string, unknown> }>;
    };
    expect(persisted.instancesByAlias.es1?.properties).toEqual({
      connectionId: "cluster1",
      index: "logs-*"
    });

    store.initialize(filesRegistry);
    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({
      connectionId: "cluster1",
      index: "logs-*"
    });
  });

  it("persists selected environment id in file view state", () => {
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({
      uri: "untitled:file-env",
      mimeType: "application/sql"
    });

    store.setSelectedEnvironmentId(file.fileId, "prod");

    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: {
        selectedEnvironmentId: "prod",
        defaultCatalogAlias: undefined,
        catalogs: {}
      }
    });
    const persisted = filesRegistry.getFile(file.fileId)?.persistentViewState?.[
      PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY
    ] as { selectedEnvironmentId?: string };
    expect(persisted.selectedEnvironmentId).toBe("prod");
  });

  it("builds execution state from the latest environment and catalog selections", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true }
    ]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({
      uri: "untitled:file-latest-state",
      mimeType: "application/plbsql"
    });

    store.setSelectedEnvironmentId(file.fileId, "dev");
    store.setProperty(file.fileId, "jdbc1", "connectionId", "first");
    store.setProperty(file.fileId, "jdbc1", "database", "old-db");
    store.setSelectedEnvironmentId(file.fileId, "prod");
    store.setProperty(file.fileId, "jdbc1", "connectionId", "second");
    store.setProperty(file.fileId, "jdbc1", "database", "new-db");

    expect(store.buildEngineState(file.fileId)).toEqual({
      payloadbuilder: {
        selectedEnvironmentId: "prod",
        defaultCatalogAlias: undefined,
        catalogs: {
          jdbc1: {
            catalogId: "Jdbc",
            properties: {
              connectionId: "second",
              database: "new-db"
            }
          }
        }
      }
    });
  });

  it("applies a query's patch when the catalog sent its properties resolved, e.g. without an empty index", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([{ alias: "es", catalogId: "elasticsearch", enabled: true }]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({ uri: "untitled:file-resolved-properties", mimeType: "application/plbsql" });
    store.setProperty(file.fileId, "es", "connectionId", "cluster2");
    store.setProperty(file.fileId, "es", "index", "");
    const submittedEngineState = store.buildEngineState(file.fileId);
    expect((submittedEngineState as { payloadbuilder: { catalogs: unknown } }).payloadbuilder.catalogs).toEqual({
      es: { catalogId: "elasticsearch", properties: { connectionId: "cluster2" } }
    });

    // use es.endpoint = '...' of another connection
    const applied = store.applyEngineStatePatch(
      file.fileId,
      { payloadbuilder: { catalogs: { es: { catalogId: "elasticsearch", properties: { connectionId: "cluster3" } } } } },
      submittedEngineState
    );

    expect(applied).toBe(true);
    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({ connectionId: "cluster3", index: "" });
  });

  it("does not apply a completion patch after the submitted connection changed", () => {
    getConfiguredCatalogAliasesMock.mockReturnValue([
      { alias: "jdbc1", catalogId: "Jdbc", enabled: true }
    ]);
    const filesRegistry = createFilesRegistry();
    const store = getPayloadbuilderCatalogStore();
    store.initialize(filesRegistry);
    const file = filesRegistry.openFile({
      uri: "untitled:file-stale-completion",
      mimeType: "application/plbsql"
    });
    store.setProperty(file.fileId, "jdbc1", "connectionId", "first");
    store.setProperty(file.fileId, "jdbc1", "database", "appdb");
    const submittedEngineState = store.buildEngineState(file.fileId);

    store.setProperty(file.fileId, "jdbc1", "connectionId", "second");
    store.setProperty(file.fileId, "jdbc1", "database", "production");
    const applied = store.applyEngineStatePatch(
      file.fileId,
      {
        payloadbuilder: {
          sessionId: "old-session",
          catalogs: {
            jdbc1: { catalogId: "Jdbc", properties: { database: "reporting" } }
          }
        }
      },
      submittedEngineState
    );

    expect(applied).toBe(false);
    expect(store.listInstances(file.fileId)[0]?.properties).toEqual({
      connectionId: "second",
      database: "production"
    });
  });
});
