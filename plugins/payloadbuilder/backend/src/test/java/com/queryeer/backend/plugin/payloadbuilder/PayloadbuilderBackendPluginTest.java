package com.queryeer.backend.plugin.payloadbuilder;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

class PayloadbuilderBackendPluginTest
{
    @Test
    void putsThePluginsChangelogFirstThenTheLibrarys()
    {
        String plugin = "# Payloadbuilder Query Engine Changelog\n\n## v0.28.0\n\n- First\n";
        String library = "Changelog\n## [v1.19.0](https://example.com) (2026-12-12)\n\n### Features\n";

        assertEquals("# Payloadbuilder Query Engine Changelog\n\n## v0.28.0\n\n- First\n\n# Payloadbuilder Library Changelog\n\n## [v1.19.0](https://example.com) (2026-12-12)\n\n### Features\n",
                PayloadbuilderBackendPlugin.changelog(plugin, library));
    }

    @Test
    void takesEitherChangelogMissing()
    {
        assertEquals("# Plugin\n", PayloadbuilderBackendPlugin.changelog("# Plugin\n", null));
        assertEquals("# Plugin\n", PayloadbuilderBackendPlugin.changelog("# Plugin\n", ""));
        assertEquals("# Payloadbuilder Library Changelog\n\n## [v1.19.0]\n", PayloadbuilderBackendPlugin.changelog(null, "Changelog\n## [v1.19.0]"));
        assertNull(PayloadbuilderBackendPlugin.changelog(null, null));
    }
}
