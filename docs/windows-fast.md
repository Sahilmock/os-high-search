# Opensky Fast on Windows

This local x64 build runs from `dist\Opensky-Fast\win-unpacked\Opensky.exe`. Keep the folder together. It is unsigned. Keep Windows security protections enabled and use the signed installation if Windows blocks the local build.

Quit the installed app from its tray menu first so the two copies do not compete for Ctrl + Space. Open the local build and choose **Use ChatGPT**. Keep **Settings → Voice → Turn speech into text on this computer** on to use bundled Whisper. **Fast** under **Your AI** can use more of your plan on supported models. It is optional.

To add Gemini, use **Settings → Your AI → Switch → API key → Google**. Enter the key in Opensky. Gemini Live shares your screen and microphone while listening, including during silence. Select ChatGPT again to make it the active connection. To switch back to the installed app, quit the local copy and start Opensky from the Windows Start menu.

## Native Windows tasks

Type one English request in the bar or speak it with local transcription enabled. The following forms use Windows directly. They need no AI turn, screenshots or automated clicks. You can type them with no provider connected. Voice still needs a working voice connection. Gemini Live and other direct audio sessions use their provider for speech.

| Try this | What happens after approval |
| --- | --- |
| `Turn on dark mode` | Sets the Windows and app color preferences for your account. |
| `Turn on light mode` | Selects light colors for both. Apps with their own settings may keep their current colors. |
| `Create a folder called Projects in Documents` | Creates Documents\Projects. |
| `Put my screenshots in a folder` | Checks the Desktop for screenshot images and offers to move them to Desktop\Screenshots. |
| `Organize screenshots in Pictures into Captures` | Checks the top level of Pictures and uses Pictures\Captures. |
| `Organize PDFs in Downloads into Bills` | Moves selected PDFs into Downloads\Bills. |
| `Move report.pdf from Downloads into Reports` | Moves that one file into Downloads\Reports. |

Use Desktop, Documents, Pictures or Downloads. If omitted, the starting folder is Desktop. Destinations are immediate subfolders of the starting folder. Use simple names up to 64 characters. The app checks only the top level. It recognizes screenshots by names starting with Screenshot or Screen Shot and a separator. It recognizes PNG, JPG, JPEG, WebP and BMP for screenshots or images. Files already inside Pictures\Screenshots stay there.

Review each change in the separate question window. Click **Allow** or use **Ctrl + Shift + Enter**. Each file has its own question. **Cancel**, **Stop** or the 24-second timeout ends the remaining work. A folder already created or file already moved stays in place. No existing file is replaced. A conflict before the first question stops the whole request. A request with more than 100 matching files stops before making changes.

These tasks are unavailable in **One window only** and workflow learning. They cannot run from a model tool call or saved workflow. Other wording can go to your AI. Use **Decide later** during setup if you want to test typed commands without an AI connection.

## Open the Windows pages

Type `open colors` or `open screenshots` in the regular bar to check navigation locally. The first opens the [Windows Colors page](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings). The second asks Explorer for the [Windows Screenshots folder](https://learn.microsoft.com/en-us/windows/win32/shell/knownfolderid). A missing folder, a different screenshot location or a personalization restriction may still require your help.

## Rebuild in the same checkout

Use Node 24 and the [repository setup steps](../CONTRIBUTING.md). This command assumes the verified Electron runtime in `node_modules/electron/dist` and the existing `vendor` folders. This build uses copies of the signed Whisper and llama programs and model files from the installed 0.9.18 release. The Windows controls helper builds from this checkout. The packaging hook checks the model hash, required programs, architectures and packaged sources.

```powershell
node scripts/windows-helper.js
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
node node_modules/electron-builder/cli.js --win --x64 --dir --publish never --config.appId=app.opensky.desktop.fast --config.productName=Opensky "--config.extraMetadata.productName=Opensky Fast" --config.directories.output=dist/Opensky-Fast --config.electronDist=node_modules/electron/dist
node scripts/verify-package.js dist/Opensky-Fast/win-unpacked/resources v0.9.18
```

## Measure the local work

Run `node scripts/run-window.js bench-local`. This uses a temporary Electron profile and generated 1440 × 810 images. The simulated account and speech checks wait 80 and 100 ms. Times are medians after warm-up, with seven startup trials and 31 trials per image check. The benchmark does not measure microphone input, model inference, network latency or real desktop actions.
