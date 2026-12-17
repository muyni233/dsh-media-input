# dsh-media-input

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的自定义 OpenAI（`openai-completions`、`openai-responses`）与 Gemini（`google-generative-ai`）模型供应商提供音视频文件读取能力，并在模型配置的**输入类型**中提供按模型开关。

## 安装与使用

在 **插件 → 添加插件** 中输入：

```text
github:muyni233/dsh-media-input
```

也可直接选择本插件的本地目录安装。

1. 安装并启用插件。
2. 打开 **设置 → 模型**，新建或编辑使用 OpenAI / Gemini 协议的自定义供应商。
3. 展开需要启用的模型，在 **输入类型** 中勾选 **音频** 或 **视频**，点击原生 **应用 / 创建** 保存（**取消**会丢弃草稿）。

每个模型默认全部关闭，不影响非自定义供应商或 Anthropic / 官方 DeepSeek 等其他协议。

## 功能与行为

- **原生一致的读取工具**：在附件服务可用时注册 `read_audio` 与 `read_video`，行为对齐原生 `read_image`：
  - 读盘前先校验格式与当前模型的音视频开关；支持后缀校验、无后缀文件魔数嗅探及容器签名校验。
  - 原始字节存入 DSH 内容寻址附件库，工具返回原生 `[TextBlock, FileBlock]`，不引入自定义会话块类型，支持会话回放、分叉与卸载降级。
  - 同时兼容原生模式与 PTC（`run_code`）模式。
- **输入框音视频附件**：通过输入框直接上传的音视频文件，在当前自定义 OpenAI / Gemini 模型开启对应开关且体积未超限时同样会随请求内联发送。
- **协议映射**：
  - **Gemini API (`google-generative-ai`)**：`{ inlineData: { mimeType, data } }`（Gemini 3+ 放入 `functionResponse.parts`，Gemini < 3 放入紧随其后的 `user` 轮次）。
  - **OpenAI Responses (`openai-responses`)**：在 `user` 与 `function_call_output` 中注入 `{ type: "input_audio", audio_url: "data:..." }` 与 `{ type: "input_video", video_url: "data:..." }`。
  - **OpenAI Chat Completions (`openai-completions`)**：注入 `{ type: "input_audio", input_audio: { data, format } }` 与 `{ type: "video_url", video_url: { url: "data:..." } }`，工具结果媒体放入紧随其后的 `user` 消息（与 `pi-ai` 的工具图片处理保持一致）。
- **预算与开关降级**：
  - 单次请求超出编码后总上限时，按“由新到旧”优先保留最新媒体；较早的工具读取结果降级为文本占位符，较早的输入框上传附件保留原始磁盘路径句柄。
  - 关闭某模型对应开关后，向自定义 OpenAI / Gemini 模型发起的后续请求会自动省略历史 `read_audio` / `read_video` 附件。
- **界面共存**：通过 `settings.models.footer` 挂接并仅向自定义 OpenAI / Gemini 模型的输入类型注入复选框，不占用 `settings.models.provider-card`，可与 `dsh-codex-ua`、`dsh-azure-compat` 共存。

## 配置

保存在当前 profile 的 `cordis.patch.yml` 中 `media-input` 条目下（通常由「设置 → 模型」的复选框自动维护）：

- `providers`：`{ [providerId]: { [modelId]: { audio: boolean, video: boolean } } }`（默认 `{}`）
- `maxAudioBytes`：单个音频文件字节上限（默认 `20971520`，20 MiB）
- `maxVideoBytes`：单个视频文件字节上限（默认 `20971520`，20 MiB）
- `maxRequestMediaBytes`：单次请求内联媒体 Base64 编码后总字节上限（默认 `50331648`，48 MiB ≈ 36 MiB 原始字节）

## 开发与验证

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm test
```

> 适配 **DSH `^0.3.0-rc.3`**。
