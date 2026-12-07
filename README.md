# Aevora

简体中文 | [English](README.en.md)

Aevora 是面向 Windows 的私人 AI 伙伴。它把角色、已确认的记忆和活动安排保存在本机 Profile 中。你可以选择对话模型，决定伙伴能使用哪些工作区工具，以及何时可以阅读、分享或联系外部服务。

## 主要功能

| 功能 | 从这里开始 |
| --- | --- |
| 对话与角色 | 在 **设置 → Aevora 角色卡** 编辑身份、表达方式和行为边界。新会话使用当前生效的角色版本。 |
| 记忆与任务续接 | 管理已确认的记忆，修订或遗忘偏好。在适用的会话中，可依据保存的记录追问任务进展。 |
| 意识空间 | 查看回放、召回依据和实际送入模型的内容。 |
| 桌面伙伴与日记 | 在 **插件 → Aevora** 管理桌面伙伴、日记和阅读能力。阅读后的日记可保留来源，也可以选段回原会话追问。 |
| 听写和语音 | 使用本地 SenseVoice 听写。实时语音可以另选识别和合成服务。 |
| 阅读、搜索与 QQ | 给伙伴设置阅读安排或搜索服务。在 **伙伴 → 外部连接** 管理 QQ Bot 和获准的对话。 |

## 从源码构建和启动

准备 Windows x64、Git、Node.js **24.9 或更新版本**和 pnpm **11.28.5**。用 `pnpm --version` 检查版本，需要时运行 `npm install --global pnpm@11.28.5` 安装。把源码检出到独立、较短的目录。首次安装和启动需要访问依赖源，以获取锁定的 npm 依赖和 Desktop 运行资源。

在 PowerShell 中运行：

```powershell
git clone https://github.com/Lelov093/Aevora.git
cd Aevora
pnpm install --frozen-lockfile
pnpm run build
.\Start.cmd --init
.\Start.cmd
```

`Start.cmd --init` 为当前检出创建本地 Profile，可以重复运行。日常双击 [Start.cmd](Start.cmd) 打开，双击 [Stop.cmd](Stop.cmd) 退出。两个入口都支持 `--check`。

## 配置第一次对话

1. 打开 **设置 → 模型**。选择 DeepSeek，或添加 OpenAI 兼容提供方。
2. 按服务商的说明填写 API 基础地址、模型 ID 及所需 API Key。使用本机模型时，先启动兼容的推理服务，再填写它的实际地址和模型 ID。
3. 保存配置并选择会话模型。新建会话发一条短消息，确认选中的模型可用。工作区工具按当前权限运行。

凭据在应用设置里管理。聊天请求会把本次组装的上下文发送给你选定的模型服务。

## 配置可选功能

| 功能 | 配置方法 |
| --- | --- |
| 本地听写 | 在语音设置中选择 SenseVoice，按提示准备模型，并允许使用麦克风。就绪后可在输入框旁开始听写。 |
| 实时语音 | 在 **设置 → 语音** 分别选择识别与合成服务。在线服务使用各自的凭据，会处理音频或待合成的文字。 |
| 伙伴阅读与搜索 | 在 **插件 → Aevora** 开启阅读，从伙伴入口设置主题、起始页和活动频率。需要搜索时，在 **设置 → 联网搜索** 配置并选定搜索服务。 |
| QQ Bot | 在 **插件 → Aevora** 启用 QQ Bot，在 **伙伴 → 外部连接** 填写官方 Bot 的 AppID 和 AppSecret。用配对码或 OpenID 添加对话，并逐条设置参与范围。解码 QQ 视频时，可在 PATH 中提供 FFmpeg，或通过 `AEVORA_QQ_FFMPEG` 指定 `ffmpeg.exe`。 |

## 本地数据

当前检出的 `.desktop-build/final-acceptance-home` 保存 Profile、会话和本地存储。Electron 数据在 `.desktop-build/final-acceptance-user-data`。日常使用同一个检出和启动入口即可继续使用原有配置。备份时先用 `Stop.cmd` 退出，再保存这两个目录。

## 模块与技术栈

| 目录 | 职责 |
| --- | --- |
| [apps/desktop](apps/desktop) | Electron 桌面壳、窗口、托盘、本地 Profile 启动和退出。 |
| [apps/desktop-host](apps/desktop-host) 与 [apps/cli](apps/cli) | 启动 Cordis 插件组合与本地 Host。Host 负责会话、权限、模型及工具调用。 |
| [apps/web](apps/web) 与 [packages/client](packages/client) | 用 React 和 Vite 构建桌面工作区及其交互。 |
| [packages/experimental](packages/experimental) | Aevora 的角色、Memory、意识空间、桌面伙伴和外部连接。 |

项目使用 TypeScript、Node.js、Electron 和 pnpm。Aevora 保留自己的角色与交互，复用 DeepSeek Harness 的 Session、Agent Loop、Context Packing 与 Storage Domain。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 启动提示缺少构建产物 | 在同一检出运行 `pnpm run build`，再执行 `Start.cmd --init`。 |
| 首次启动需要等待 | 保持启动终端打开，等锁定的 Desktop 运行资源准备完成。 |
| 模型返回认证或额度错误 | 检查选中的服务商、端点、模型 ID、密钥和服务商额度。 |
| 麦克风可用但听写未就绪 | 在语音设置检查识别器的模型准备状态和麦克风权限。 |

## 来源与许可

Aevora 基于 DeepSeek Harness 与 Cordis，保留上游许可和随源码分发的第三方声明。 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
