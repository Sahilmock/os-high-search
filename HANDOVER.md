# Opensky Fast Terminal V3

Run `dist/Opensky-Fast-Terminal-V3/win-unpacked/Opensky.exe`. Quit other copies first. Keep the whole folder together. Local unsigned Windows x64, Opensky Fast 0.9.19. V3 EXE SHA-256 `0967BCCF7FE3A5F8E4FC5CF97123877E21AADE81726537DC3E1093D6F6D76595`.

## Baseline and build

- Branch `opensky-terminal-dev`, local V3 changes on verified V2 commit `7c27c62`. Reconstructed baseline `1b8e947` matched all 138 original app and asset files. The original build commit remains unknown.
- Preserve `dist/Opensky-Fast-Terminal/` and `dist/Opensky-Fast-Terminal-V2/`. V2 EXE SHA-256 `682BC9E63679D83A6102B21D6E1769ECD44FBC29C28C8DDFCBDAC6B63BF79298`.
- Use Node 24, verified vendor files, Electron 45.7.0 in node_modules/electron/dist and electron-builder 26.18.1. Set CSC_IDENTITY_AUTO_DISCOVERY=false. `npm run pack:terminal` targets V3. A OneDrive desktop.ini race required staging via `-- --config.directories.output=<fresh local path>` then copying to V3. Verify with `node scripts/verify-package.js dist/Opensky-Fast-Terminal-V3/win-unpacked/resources v0.9.19`.

## Behavior

- Gemini direct/desktop calls, desktop action batches, local browser and Windows tasks feed app/tool-history.js. The existing bar UI channel sends redacted snapshots every 50 ms. app/tool-panel.js lazily expands 64 records with up to 16,384 characters per stream. Shell updates wait for complete lines to protect split credentials and markers. Disk logs retain their existing separate policy.
- Manual approval by default. Automatic mode requires a matching program or exact command plus the existing safety rules. Program matching cannot prove task relevance. The reported unrelated command was not reproduced. V2 allowed repeated successful commands. V3 blocks matching successes per request and canonical starting directory. Terminal DONE requires tool evidence and a delivered successful result.

## Windows verification

- 347 focused tests passed. npm run check passed with 1,998 passes and 13 skips on rerun after a clipboard timing failure. Package verification, native launch, Python lines, incremental PowerShell, failure, invalid then corrected input, denial, table columns and duplicate checks passed. Offscreen panel checked with a mock clipboard. No live provider tests.
- Final V2 / V3 medians on this PC. Three fresh profiles each to setup plus native module load, 1091 / 1005 ms. Aggregate process working set one second later, 569.4 / 568.8 MiB. 90 warm Write-Output commands per version through packaged Electron in Node mode with local approval stub, logging off and V3 snapshots serialized, 35.01 / 35.57 ms (p95 43.62 / 44.73). Command timing excludes rendering and network.
