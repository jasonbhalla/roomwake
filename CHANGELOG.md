# Changelog

Notable changes to Roomwake. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow [Semantic Versioning](https://semver.org/) from the first release.

## Unreleased

### Added

- A WebGL2 surface-splatting renderer for rooms made of surfels.
- Live direct light: bulbs with soft shadows from cube shadow maps drawn from the surfels.
- Live bounced light: patches, form factors computed in web workers, and a radiosity solve on the GPU each frame.
- A blend between the scan as captured and the room lit live.
- The `.rwk` room file format.
- A test room ("study") built procedurally and lit by a path tracer, with `npm run room`.
- The demo page, a headless screenshot script, tests and continuous integration.
