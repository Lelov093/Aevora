# Aevora

[简体中文](README.md) | English

Aevora is a personal AI companion for Windows. It keeps its identity, confirmed memories, and activity settings in a local profile. Choose the model for each conversation, decide which workspace tools it can use, and grant permission for reading, sharing, or connecting to external services.

## Features

| Feature | Where to start |
| --- | --- |
| Chat and identity | Edit the companion's identity, style, and boundaries in **Settings → Aevora role card**. New conversations capture the active revision. |
| Memory and task follow-up | Manage confirmed memories and revise or forget preferences. Ask for progress on a saved task when the record applies to the conversation. |
| Conscious Ocean | Review session playback, recall sources, and the actual input sent to a model. |
| Desktop companion and diary | Manage the desktop companion, diary, and reading in **Plugins → Aevora**. Diary entries can retain their sources. Select a paragraph to follow up in its original conversation. |
| Dictation and voice | Dictate locally with SenseVoice. Live voice can use separate recognition and speech synthesis services. |
| Reading, search, and QQ | Schedule reading or configure search. Manage QQ Bot and authorized conversations under **Companion → External connections**. |

## Build and start from source

Use Windows x64, Git, Node.js **24.9 or newer**, and pnpm **11.28.5**. Check with `pnpm --version`. If you need this version, install it with `npm install --global pnpm@11.28.5`. Use a short, separate checkout path. The first install and launch need access to dependency sources for the pinned npm packages and Desktop runtime resources.

Run these commands in PowerShell.

```powershell
git clone https://github.com/Lelov093/Aevora.git
cd Aevora
pnpm install --frozen-lockfile
pnpm run build
.\Start.cmd --init
.\Start.cmd
```

`Start.cmd --init` creates a local profile for this checkout and can be run again. Double-click [Start.cmd](Start.cmd) to open the app and [Stop.cmd](Stop.cmd) to quit. Both accept `--check`.

## Configure your first conversation

1. Open **Settings → Models**. Choose DeepSeek or add an OpenAI-compatible provider.
2. Enter the provider's API base URL, model ID, and API key where required. For a local model, start its compatible inference server and use its actual URL and model ID.
3. Save and select a model for the conversation. Start a new conversation and send a short message to confirm that it works. Workspace tools follow the active permission settings.

Manage credentials in the app settings. Chat requests send the assembled context to the selected model provider.

## Configure optional features

| Feature | Setup |
| --- | --- |
| Local dictation | Select SenseVoice in the voice settings, prepare the model as prompted, and grant microphone access. Use the microphone next to the input box when ready. |
| Live voice | Choose recognition and synthesis services independently in **Settings → Voice**. Online services have their own credentials and process audio or text for synthesis. |
| Companion reading and search | Enable reading in **Plugins → Aevora**, then set a topic, starting page, and frequency in the companion's reading settings. Configure and select a provider in **Settings → Web search** when needed. |
| QQ Bot | Enable QQ Bot in **Plugins → Aevora**. Enter the official bot's AppID and AppSecret under **Companion → External connections**. Add conversations by pairing code or OpenID and set participation for each one. For QQ video decoding, put FFmpeg on PATH or point `AEVORA_QQ_FFMPEG` to `ffmpeg.exe`. |

## Local data

The checkout's `.desktop-build/final-acceptance-home` contains the profile, sessions, and local storage. Electron data lives in `.desktop-build/final-acceptance-user-data`. Keep using the same checkout and launch entry to retain your configuration. To make a backup, quit with `Stop.cmd` and copy both directories.

## Architecture and technology

| Directory | Responsibility |
| --- | --- |
| [apps/desktop](apps/desktop) | Electron shell, windows, tray, and the local profile's startup and shutdown. |
| [apps/desktop-host](apps/desktop-host) and [apps/cli](apps/cli) | Start the Cordis plugin composition and local Host. The Host owns sessions, permissions, model requests, and tool calls. |
| [apps/web](apps/web) and [packages/client](packages/client) | Build the workspace and its interactions with React and Vite. |
| [packages/experimental](packages/experimental) | Aevora's identity, Memory, Conscious Ocean, desktop companion, and external connections. |

Aevora uses TypeScript, Node.js, Electron, and pnpm. It provides its own identity and interactions and reuses DeepSeek Harness for Session, Agent Loop, Context Packing, and Storage Domain.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Startup reports missing build artifacts | Run `pnpm run build` in the same checkout, then run `Start.cmd --init`. |
| First launch takes time | Keep the launch terminal open while it prepares the pinned Desktop runtime. |
| Model returns an authentication or quota error | Check the selected provider, endpoint, model ID, key, and provider quota. |
| The microphone works but dictation is unavailable | Check the recognizer's model status and microphone permissions in the voice settings. |

## Origins and licensing

Aevora builds on DeepSeek Harness and Cordis. The upstream license and third-party notices accompany the source. [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
