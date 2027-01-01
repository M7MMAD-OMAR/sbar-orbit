# Orbit 0.4.6

Maintenance release for 2 January 2027.

- The website, desktop settings and user guides are available in Arabic and
  English. `ORBIT_LANG=ar` selects Arabic CLI help and MCP tool descriptions.
- The Hyprland adapter checks placement before mapping and aligns window
  capture geometry. A verified compositor build is required.
- Terminal review cancels on Escape even before the image acknowledgement.

## Verification and limits

The release artifacts include source and registry-format archives with SHA-256
sidecars. The verification report identifies the exact source commit and checks
run by the hosted build. No Windows installer is included in this release.

Native control requires Linux and a compatible Hyprland installation. The local
broker, panel, and plugin passed readiness checks. On the tested host, the
Calculator launch was refused before opening because some process identities
were unavailable. New-window opening and capture were not verified end to end
on that host.
