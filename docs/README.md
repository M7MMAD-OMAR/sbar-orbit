# Orbit native desktop documentation

[العربية](ar/README.md)

Orbit opens and controls original installed applications on explicit visible
numbered workspaces. The implemented native adapter targets Linux Hyprland;
operation-specific application measurements are indexed below. Complete
application and cross-platform compatibility remain unfinished.

## Current operational guidance

The product contract and current guides describe today's behavior. A dated report,
release note, research proposal or old compliance entry describes its recorded
source; it does not grant permission or reinstate a removed restriction. Preserve
failed historical results without treating them as current runtime policy.

- [Product contract](desktop-only.md)
- [Actual platform support](support-tiers.md)
- [Current acceptance index](acceptance.md)
- [Keyboard reliability and measured selection replacement](native-input-reliability.md)
- [Architecture and diagram](architecture.md)
- [Installation](agent-install.md), [CLI](cli.md), [MCP](connectors.md)
- [Updates](updates.md) and [diagnostics](diagnostics.md)

## Language

On Linux, select the panel language under Settings, Interface, then restart the
panel. `ORBIT_PANEL_LANG` overrides that choice for an individual panel launch.
The Windows management view has a separate language menu that applies immediately.
Both views offer English, Arabic and the system language.

Set `ORBIT_LANG=ar` for Arabic terminal help, installer progress and Kitty review
prompts, or `ORBIT_LANG=en` for English. Those tools use the system locale when
there is no override. Put `ORBIT_LANG=ar` in the MCP host's server environment to
request Arabic tool descriptions. Commands, tool IDs and machine JSON use their
existing formats in either language.
- [Adapter contract](porting.md) and [remaining work](roadmap.md)
- [Build and package releases](packaging.md)
- [Efficiency execution plan, benchmarks and test gates](efficiency-plan.md)
- [Read-only accessibility host and future reference safety gates](accessibility-host-design.md)
- [Pinned agent-desktop comparison and integration limits](research/agent-desktop.md)
- [Pinned GTK4, Qt6 and libatspi identity lifetime audit](research/atspi-identity-lifetimes.md)
- [Installed GTK/libatspi provenance and remaining proof gaps](research/installed-atspi-provenance-2026-11-04.md)
- [Original Calculator live evidence and capture failure limits](efficiency-native-acceptance-2026-11-04.md)

## Dated evidence and release records

- [Release 0.4.4 and campaign freeze](https://github.com/M7MMAD-OMAR/sbar-orbit/blob/0995fa805bf8ad845c4c6a6f54c0ff5510df3f7d/docs/release-0.4.4.md)

- [22 October native application and shared clipboard measurements](native-acceptance-0.3.0.md)
- [Earlier original application openings](native-opening.md)
- [Earlier external-agent failures](external-agent-acceptance.md)
- [Historical compositor incident](native-handoff-incident.md)
- [Published release 0.4.2](https://github.com/M7MMAD-OMAR/sbar-orbit/releases/tag/v0.4.2)
- [0.4.3 source candidate and outstanding release gates](https://github.com/M7MMAD-OMAR/sbar-orbit/blob/0995fa805bf8ad845c4c6a6f54c0ff5510df3f7d/docs/release-0.4.3.md)
- [Release 0.3.3](https://github.com/M7MMAD-OMAR/sbar-orbit/blob/0995fa805bf8ad845c4c6a6f54c0ff5510df3f7d/docs/release-0.3.3.md) and [changelog](../CHANGELOG.md)
- [Research record scope](../experiments/README.md)

Removed browser, profile-cloning, viewer and private desktop guides are available
only through Git history. They are not supported operational instructions.
