import { beforeEach, describe, expect, it, vi } from "vitest";

const registerContributionMock = vi.hoisted(() => vi.fn());

vi.mock("./catalog-contributions", () => ({
  registerPayloadbuilderCatalogContribution: registerContributionMock
}));

import { registerPayloadbuilderFilesystemCatalogContribution } from "./filesystem/filesystem-catalog-contribution";
import { registerPayloadbuilderHttpCatalogContribution } from "./http/http-catalog-contribution";

describe("payloadbuilder's own catalogs", () => {
  beforeEach(() => {
    registerContributionMock.mockReset();
  });

  it("registers the filesystem catalog, without a panel", () => {
    registerPayloadbuilderFilesystemCatalogContribution();

    expect(registerContributionMock).toHaveBeenCalledWith({
      catalogId: "filesystem",
      title: "Filesystem",
      defaultAlias: "fs",
      allowMultiple: false
    });
  });

  it("registers the http catalog, without a panel", () => {
    registerPayloadbuilderHttpCatalogContribution();

    expect(registerContributionMock).toHaveBeenCalledWith({
      catalogId: "http",
      title: "HTTP",
      defaultAlias: "http",
      allowMultiple: false
    });
  });
});
