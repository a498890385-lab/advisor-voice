# 浏览器语音与前台工具示例

这是随 `@mossai/mosslive` npm 包分发的可选应用示例，使用 `npx @mossai/mosslive demo` 启动。它展示麦克风输入、音频播放与回执、前台工具调用，以及通过同一条连接进行后台委派。

## 推荐启动方式

运行 `npx @mossai/mosslive@0.1.0 demo`，按提示配置模型和凭据。已安装本地 SDK 文件时运行 `npx moss-live demo`。通过 `demo doctor --config ./moss-live.config.json` 可检查已有配置。

## 从完整源码运行

先在仓库根目录运行 `npm ci`，然后安装独立示例的依赖：

```sh
cd examples/browser-demo
npm install --no-save ../..
npm start
```

首次启动填写 MOSS 地址和后台模型配置，然后打开命令输出的本地网址。Pi 通过 SDK 的依赖安装，无需单独安装。

## 只下载了示例文件

安装配套 SDK 文件后启动：

```sh
npm install /absolute/path/mossai-mosslive-0.1.0.tgz
npm start
```

也可用 `npm install @mossai/mosslive@0.1.0` 替代本地安装命令。

## 使用现有配置

```sh
npm start -- --config /absolute/path/moss-live.config.json
npm run doctor -- --config /absolute/path/moss-live.config.json
```

密钥从 `MOSS_API_KEY`、`CUSTOMER_BACKEND_KEY` 环境变量读取；交互终端也可隐藏输入，不写入配置文件。`doctor` 检查本地配置；连接测试在启动会话后进行。

## 新建会话与默认人设

示例不传入人设或 instructions，使用服务端默认设置。右上角加号结束旧会话并取消后台任务，清空记录后连接新的 session；会话记忆范围为 session。点击圆球可以展开或收起当前对话记录。

## 后台任务状态

委派期间，右上方显示任务排队、执行、进度更新、结果回传和最终状态。收到服务端回执后显示完成或失败；断开连接时未结束任务显示状态未确认。新会话清空任务列表。任务标题截取公开委派任务描述的前 40 个字符；推理任务统一显示“正在思考”。任务卡片展示状态和标题，进度内容交由实时对话表达。

## 历史会话

右上角时钟按钮打开历史列表，可按时间查看之前的会话文字。记录仅保存在当前浏览器的当前站点，刷新后仍保留；保留最近 50 个会话，每个会话最多 512 条文字记录，不保存音频。查看历史不会向模型发送旧记录，也不会恢复旧连接。浏览器存储受限或已满时，界面会提示保存失败。

清除站点数据会删除历史记录。

## 前台工具示例

启动语音会话时，网页通过 `session.update` 注册 `get_local_time`。前台模型发起调用后，网页读取设备时间，通过 `conversation.item.create` 回传结果；收到对应的 `conversation.item.created` 后发送 `response.create`，在 `response.call_ids` 中指定该调用，触发续答。

工具定义位于 `web/js/client-demo.js`，执行与回传位于 `web/js/public-session.js`。开发自己的应用时替换为自己的工具定义和处理逻辑。Pi 使用的后台工具由 `pi.tools` 单独配置。

## 复用自定义 Harness

配置 `harness: "custom"` 和 `adapter: "./adapter.mjs"`；模块导出 `createRunner()`，返回 SDK 的 `run(task, {signal, reportProgress})`。后台接入逻辑与 Pi 相同。

## 配置

完整配置见 `config/config.example.json`。

- `moss`：公开 WebSocket 地址、模型、最终用户 ID、凭据变量名及 `delegation`（`client` 或 `none`）。WSS 用于远程服务；本地开发可用 loopback WS。
- `pi`：后台 provider、model、base_url、api、key_env、workspace、agent_dir 和 tools。支持 `openai-completions`、`anthropic-messages`。SDK 使用对应的 camelCase 选项，详见类型定义。
- `pi.workspace`：按会话创建独立子目录；同一会话内任务共享文件，不同会话分开。工作文件由应用管理，系统沙盒由部署环境提供。
- `pi.agent_dir`：每次任务创建独立临时配置，完成或失败后清理。后台密钥只进入执行环境；不写配置、不传给 MOSS。
- `pi.tools`：CLI 默认只读工具；SDK 默认无工具。修改文件或使用 Bash 需显式启用。通过 `pi.extensions`、`pi.skills`、`pi.prompt_templates`、`pi.themes`、`pi.context_files` 配置资源路径，通过 `pi.mcp_config_file` 接入现有 MCP 配置。
- `pi.cancel_grace_ms`：发送取消后等待正常退出的时间，默认 1000 毫秒，可配置；随后检查并停止拥有的本地工具进程。设备和远程操作需由各自适配器处理停止与清理。

最终提交给实时对话的摘要最多 2000 个 Unicode 字符。配置 `summarizer` 模块路径并导出 `async summarizeResult(result, task, { signal, maxChars })`，即可通过统一委派桥处理超长结果。

### 执行与 Pi 配置

`max_concurrency` / `max_queue` 分别设置并发和排队容量；`execution_timeout_seconds: 0` 取消执行时限。`max_progress_bytes` 默认 600，以兼容现有服务；确认目标服务支持后可调大，单条仍不超过 2000 个 Unicode 字符。`max_pending_writes` / `max_task_records` 默认 256 / 4096，可增大或设为 `null`。`ack_timeout_ms` / `cancel_grace_ms` 分别设置回执和取消等待。

`pi.thinking` 默认 `off`，可按模型能力调整为 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`。非 `off` 时默认启用模型 reasoning 能力声明，也可用 `pi.reasoning` 明确配置。`pi.pass_env` 列出工具所需的环境变量名。资源字段和 `summarizer` 的相对路径基于 Demo 配置文件所在目录；MCP 配置中的文件路径使用绝对路径。

## 测试

```sh
npm test
```

测试运行真实 Pi，使用本地模拟 MOSS / 模型服务，无需真实 API Key。包含前台工具回传、音频转发、播放回执、断连取消和服务访问控制。
