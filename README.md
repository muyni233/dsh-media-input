# ![](icon.svg) dsh-media-input

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的自定义 OpenAI 与 Gemini 模型提供**音视频文件读取工具与内联输入能力**，并在模型配置的**输入类型**中提供按模型开关。

`DSH ^0.3.0-rc.3` · `按模型控制` · `OpenAI & Gemini` · `默认关闭`

## 安装与使用

在 **插件 → 添加插件** 中输入（或选择本地目录安装）：

```text
github:muyni233/dsh-media-input
```

1. 启用插件后，打开 **设置 → 模型**，新建或编辑使用 OpenAI / Gemini 协议的自定义供应商。
2. 展开目标模型，在 **输入类型** 中勾选 **音频** 或 **视频**，点击 **应用 / 创建** 保存（**取消** 丢弃草稿）。

## 功能说明

- **读取工具与直传**：注册与 `read_image` 一致的 `read_audio`、`read_video`（校验模态开关、扩展名与文件魔数，存入内容寻址附件库，兼容原生与 PTC `run_code` 模式）；输入框直接上传的音视频在开启对应开关时也会内联发送。
- **支持格式**：
  - **音频 (`read_audio`)**：`.mp3`、`.wav`、`.m4a`、`.ogg` / `.oga`、`.opus`、`.flac`、`.aac`、`.weba` / `.webm`、`.aif` / `.aiff`
  - **视频 (`read_video`)**：`.mp4` / `.m4v`、`.webm`、`.mov`、`.mpeg` / `.mpg`、`.avi`、`.flv`、`.3gp` / `.3gpp`、`.wmv`、`.mkv`

| 协议 (`api`) | 请求体内联映射 |
| --- | --- |
| `google-generative-ai` | `user` 与 `functionResponse.parts` 中注入 `{ inlineData: { mimeType, data } }`（仅适配 Gemini 3+ 格式） |
| `openai-responses` | `user` 与 `function_call_output` 中注入 `input_audio` / `input_video` Data URL |
| `openai-completions` | 注入 `input_audio` / `video_url`，工具读取媒体放入后续 `user` 消息 |

## 配置与边界

Profile 配置命名空间：`media-input`

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `providers` | `{}` | 按自定义供应商与模型保存的 `{ audio, video }` 开关 |
| `maxAudioBytes` | `20971520`（20 MiB） | 单个音频文件原始字节上限 |
| `maxVideoBytes` | `20971520`（20 MiB） | 单个视频文件原始字节上限 |
| `maxRequestMediaBytes` | `50331648`（48 MiB） | 单次请求内联媒体 Base64 编码后总字节上限（约 36 MiB 原始字节） |

- **作用范围**：仅作用于自定义供应商的 `openai-completions`、`openai-responses`、`google-generative-ai` 协议，不影响内置供应商或其他协议。
- **预算与开关降级**：单次请求超限时按“由新到旧”优先保留最新媒体，较早项自动降级为文本占位或路径句柄；关闭开关后后续请求自动省略历史音视频数据。

## 开发

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm test
```
