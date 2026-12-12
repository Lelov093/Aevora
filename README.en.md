# Aevora

[简体中文](README.md) · English

Aevora is a desktop AI companion for Windows. Chat, work with files, schedule reading and pick up a task the next day in the same workspace. Your local profile holds the character, conversations, memories and task progress. You choose the chat model, either through a cloud provider or a local inference server you run.

[Install and start](#install-and-start) · [Configure a model](#configure-a-model) · [Companion features](#companion-features) · [Optional services](#optional-services) · [Back up and update](#back-up-and-update) · [Project structure](#project-structure) · [Troubleshooting](#troubleshooting)

## Find your way around

| What you want to do | Where to start |
| --- | --- |
| Personalize the companion | Open **Settings → Aevora role card** to set an identity, tone and limits. New chats use the active version. Existing chats keep the version captured when they were created. Review, revise or forget preferences in Memory. |
| Understand a reply | Select a request in **Cognitive Space** to see its sources, why memories were recalled and what reached the model. Preview how a change might affect future requests. Historical requests stay intact. |
| Pick up unfinished work | Go to **Companion → Companion activity** to return to the original chat for a question, a reading discovery or a long-term goal. Open an entry in **Diary** to see its sources. |
| Control interruptions | Under **Companion → Desktop companion**, manage proactive messages, spoken announcements and background reading separately. Quiet the companion while you work and restore the notifications you want later. |
| Personalize the workspace | Choose Spring Cel, Dusk Rain Glass, Cloud Whale Route or another theme in **Settings → Appearance**. Your workspaces, chats and settings carry across themes. |

## Install and start

This repository contains the source for the Windows x64 desktop app. You need Git, Node.js **24.9.0 or later** and pnpm **11.28.5**. The instructions below use PowerShell and work with Node.js 24.11.1. Allow disk space and internet access for dependencies and first-launch downloads. Cloud services require credentials. Local chat requires a separate inference server and model.

Choose a short, writable parent directory. Check the tools below. If pnpm is missing, you can install it with `npm install --global pnpm@11.28.5`.

```powershell
git --version
node --version
pnpm --version
```

**Clone with Git.** The build reads the current commit ID. GitHub's Download ZIP omits this information.

```powershell
git clone https://github.com/Lelov093/Aevora.git
Set-Location Aevora
pnpm install --frozen-lockfile
pnpm run build
.\Start.cmd --init
.\Start.cmd
```

Run one command at a time and resolve any errors before continuing. The initialization step creates a profile for the new checkout. Keep the terminal open while the desktop runtime is prepared. On subsequent days, double-click [Start.cmd](Start.cmd) to open the app or bring its existing window forward. Double-click [Stop.cmd](Stop.cmd) to quit normally. Confirm in the app if a task is still running.

## Configure a model

You only need one working model to chat. Open **Settings → Models** and choose the setup that matches your service.

| Service | What to configure |
| --- | --- |
| DeepSeek | Edit DeepSeek, enter your API key and save. For the official service, keep the default model list and `https://api.deepseek.com/anthropic`. This adapter uses Anthropic Messages. |
| Another listed provider | Choose **Add model provider → Third-party model provider**, select a service, enter its credentials and save. |
| A self-hosted or compatible API | Start the server first. Under **Add model provider → Custom model API**, enter a unique provider ID, display name, base URL and any required key. Choose the matching protocol from OpenAI Chat Completions, OpenAI Responses and Anthropic Messages. Fetch available models or add at least one model ID manually. |

Suppose your server accepts requests at `http://127.0.0.1:8000/v1/chat/completions` and advertises a model named `my-chat`. Use the values below as an example, substituting the actual address and model ID.

| Field | Example |
| --- | --- |
| Provider ID | `local-chat`. Start with a lowercase letter, then use lowercase letters, digits or hyphens. |
| Display name | Local assistant |
| API protocol | OpenAI Chat Completions |
| Base URL | `http://127.0.0.1:8000/v1`. Omit the trailing `/chat/completions`. |
| Model ID | `my-chat` |

Save, create a chat, select the model and send a short greeting. Once it replies, grant access to workspace files, shell commands or the web as needed. Cloud model requests may incur charges.

## Companion features

Manage the diary, reading, QQ and related features under **Plugins → Aevora**. After enabling a feature, select the sources, conversations and actions it may use.

### Reading and topic research

- **Reading schedule** — Open **Companion → Diary → Reading schedule**. Set a topic or starting page, time, number of attempts and sharing preference. Configure web search for further exploration. Background diary writing has its own permission.
- **Topic research** — Under **Companion → Diary → Topic research**, enter a question, approved public HTTPS pages, a check interval, an end time and an attempt limit. The companion reads those pages in rotation, anonymously, and saves excerpts and their sources. It skips redirects and uses neither search nor a model for these checks. Failed attempts count toward the limit. Checks stop at the deadline or when the allowance runs out.
- **Share inbox** — Open **Companion → Share inbox** to find a missed notification. A discovery counts as opened once the original message is located. If delivery needs review, check that message before deciding what to do.

### Continue a goal over several days

For example, you can ask the companion to organize notes from two meetings and independently check for omissions.

1. Under **Companion → Companion activity → Long-term goals**, choose **New goal**. Select a workspace, describe the goal and completion criteria, record progress, dependencies and the next step, then create the task chat.
2. Enter one approved item per line. Specify the expected output, token limit and timeout separately for **Organize** and **Independent check**.
3. Choose **Review and delegate**. Verify the instructions and numbered material before running either task or both. Each task can call the selected model once. It receives only its own instructions and the numbered material. It cannot read chat history, private memories, files or the web.
4. Return to the original task, open the deliverables and check the results. You can pause, continue or mark the goal complete. Continuing restores the card controls. A new model request needs an explicit delegation.

### Growth and usage

**Companion → Growth** shows the built-in technical source verification method and work methods extracted from your chats. Reserve an idle chat for a one-turn trial. Its next ordinary message consumes the reservation even if it falls outside the method's scope. Record your rating afterwards. You can adopt, pause or restore the technical research method. A trial grants no additional permissions and does not activate a method permanently.

**Companion → Usage and speed** breaks down attempts across the chat, subtasks and auxiliary calls. It shows known token counts, timings and cost estimates where usage and prices are available. Check the provider's bill for missing charges or usage.

## Optional services

| Feature | Setup |
| --- | --- |
| Local dictation | Select local SenseVoice in **Settings → Voice**, prepare the recognition model and allow microphone access. Start dictation next to the message input once the model is ready. |
| Voice conversations | Configure speech recognition and synthesis separately in Voice settings. Supply each service's credentials as needed. Check recording and playback separately. Restoring desktop notifications leaves the microphone off if it was off. |
| Web search | Choose a service under **Settings → Web search**, enter its credentials and save. Searches may incur charges. |
| QQ Bot | Enable QQ under **Plugins → Aevora**. Enter the official bot's AppID and AppSecret under **Companion → External connections**. Add conversations by pairing code or OpenID and set permissions for each. For video decoding, put FFmpeg on PATH or set `AEVORA_QQ_FFMPEG` to the full path of `ffmpeg.exe` before launch. |

**Where data goes** — The app stores conversations and settings locally. The selected model receives the context assembled for a request, which can include memories, selected file content and tool outputs. Online speech, search or QQ services process the relevant audio, text, queries or messages. Manage secrets in the app and remove sensitive information from screenshots and logs before sharing them.

## Back up and update

Keep using the same checkout. Double-click `Stop.cmd` and run `.\Stop.cmd --check` to verify the app has stopped. Back up both directories together outside the repository and treat the backup as private.

| Path relative to the repository | Contents |
| --- | --- |
| `.desktop-build/final-acceptance-home` | Profile, sessions, plugin storage and local models |
| `.desktop-build/final-acceptance-user-data` | Electron user data and interface state |

Use the following commands after backing up a checkout with no local source edits. If Git reports conflicts or diverging branches, preserve your changes and review the differences before proceeding.

```powershell
git pull --ff-only
pnpm install --frozen-lockfile
pnpm run build
.\Start.cmd
```

The `--check` option only inspects the launcher and instance state. Updates reuse the existing profile. Skip initialization on updates. If a profile appears incomplete despite existing data, check the checkout path and your backup before changing any files.

## Project structure

Aevora uses TypeScript, Node.js and pnpm workspaces. Electron hosts the desktop windows. React and Vite power the interface. The host composes plugins through Cordis and uses DeepSeek Harness for sessions, model calls, context assembly, tool permissions and storage.

| Directory | Responsibility |
| --- | --- |
| [apps/desktop](apps/desktop) | Windows, tray, desktop companion, startup and shutdown |
| [apps/desktop-host](apps/desktop-host) · [apps/cli](apps/cli) | Local profile, host startup and plugin composition |
| [apps/web](apps/web) · [packages/client](packages/client) | Chat workspace, sidebar, themes, settings and shared components |
| [Companion controls](packages/experimental/aevora-control) · [Identity](packages/experimental/aevora-identity) | Activity, reading, growth, long-term goals, external connections and role versions |
| [Memory](packages/experimental/memory) · [Cognitive Space](packages/experimental/conscious-ocean) | Memory revisions, recall, request sources and impact previews |
| [Models](packages/llm) · [Sessions](packages/session) · [Storage](packages/storage) | Model adapters, session events and persistence |

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| `git rev-parse HEAD` fails during the build | Run `git status` in the repository root. If the source came from a ZIP archive, clone with Git into a new directory. |
| The launcher reports a missing artifact or profile | Run `.\Start.cmd --check`. Verify the install and build completed in this directory. A fresh checkout also needs `.\Start.cmd --init` once. |
| The first launch takes time | Keep the terminal open. If a download fails, check access to the dependency registry and runtime download hosts before retrying. |
| A model returns 401, 404 or cannot connect | Check the API key and permissions, protocol and base URL, model ID, local server process and listening port. |
| Reading is enabled but nothing appears | Review permissions, next run, remaining attempts, sharing mode, quiet settings and the share inbox. |

## Credits and license

Aevora builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and Cordis. See the [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
