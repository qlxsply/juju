## Rust + Tauri 技术架构设计

设计目标：以 Rubick 为架构参考，构建支持动态安装、卸载、升级、数据查询和持久化调度的桌面平台。本文为可实施的设计基线，不是已编译验证的工程。

# 01 / 范围与关键决策

宿主负责公共基础设施，插件负责业务界面与任务逻辑。新增办公工具无需修改或重新编译宿主；新增底层中间件协议驱动则通常需要发布宿主新版本。第一版不兼容 Rubick 或 uTools 插件，不支持任意原生动态库。

默认面向单机、单用户、受信任或经审核的插件，支持 Windows、macOS、Linux 的目标架构。第一版采用独立插件窗口、托盘常驻；退出进程或机器关机时不执行任务。若必须在桌面退出后继续运行，后续拆出独立后台服务。

Rubick 的可借鉴部分：外部资源包、动态渲染容器、宿主桥接接口、生命周期事件、安装与卸载。其官方实现采用 Electron BrowserView 和预加载脚本，插件通过宿主接口访问原生能力 \[1–3\]。不复制其示例中关闭网页安全或启用 Node.js 的配置。

# 02 / 总体架构

Desktop Shell (Tauri / TypeScript)  
\|-- Main window: search / settings / task center  
\|-- Plugin WebView: independent UI  
+-- Host Bridge (typed requests / events)  
\|  
Rust Core / Permission Gate  
\|-- Plugin Manager / Registry  
\|-- Connection Manager / Data Adapters  
\|-- File Service / Secret Store  
\|-- Scheduler / Durable Job Queue  
\|-- Worker Supervisor --\> JS Worker Process  
+-- SQLite / Audit / Event Router

界面与后台执行分离：WebView 只负责交互；调度器只负责触发；Worker 执行业务处理；所有中间件与文件访问均经宿主服务。后台任务不依赖插件窗口是否存在。

# 03 / 插件包与生命周期

插件采用 ZIP（压缩归档格式）分发，支持本地导入与远程仓库。构建产物包含静态页面和打包后的后台 JavaScript，不在安装时执行 npm 脚本。宿主维护插件版本、权限、状态和安装路径。

daily-report/  
plugin.json  
ui/index.html  
ui/assets/...  
worker/index.js  
icon.png  
checksums.json

示例清单（自定义协议，非 Tauri 原生配置）：

{  
"id": "com.example.daily-report",  
"version": "1.0.0",  
"hostApi": "^1.0.0",  
"name": "日报生成",  
"ui": "ui/index.html",  
"worker": "worker/index.js",  
"features": \[{"id":"report","keywords":\["日报"\]}\],  
"handlers": \["generateReport"\],  
"permissions": \["mysql.query", "fs.write",  
"schedule.manage", "storage.private"\]  
}

安装：下载到临时目录 → 验证签名、摘要、清单与版本 → 安全解压 → 用户授权 → 原子切换版本目录并登记 → 注册搜索入口。失败时保留旧版本；启动时清理未完成的安装事务。

启用后可打开界面或按需启动 Worker。关闭窗口仅释放界面资源；禁用插件停止新任务派发并撤销会话；卸载先禁用，再取消或等待在途任务、注销事件和调度、释放连接租约、移除资源。插件数据默认保留，用户可明确选择删除。

升级采用版本化目录与执行版本固定：暂停新派发，等待旧任务结束，执行受控数据迁移，再切换活动版本。失败回滚；不可逆迁移必须备份并提示。

# 04 / 宿主接口与运行时

Tauri 2.x 使用 WebviewWindowBuilder 动态创建窗口，自定义资源协议提供插件静态资源，initialization_script 注入受控桥接代码。独立窗口优先；同窗多 WebView 依赖不稳定接口，后续验证 \[4–6\]。每个插件应有独立来源及会话，不能只靠路径区分。

SDK（Software Development Kit）由宿主提供 TypeScript 类型定义、调用封装和开发工具。界面通过 IPC（Inter-Process Communication）调用 Rust；后台 Worker 使用独立进程的标准输入输出消息通道。两者共享同一业务接口和授权逻辑。

// Proposed SDK contract (not existing Tauri APIs)  
interface Host {  
call\<T\>(method: string, params: unknown): Promise\<T\>;  
subscribe(topic: string, cb: (event: unknown) =\> void):  
Promise\<() =\> void\>;  
}  
// Request: {requestId, method, params, apiVersion}  
// Response: {requestId, ok, result?, error?}

宿主根据 WebView 实例或 Worker 专属通道识别插件，不信任请求中自报的插件身份。每次调用检查活动版本、权限、资源授权、参数和限额；错误统一返回 code、message、retryable，日志记录 requestId。

后台推荐独立 Rust Worker 可执行程序，内部嵌入 rquickjs。每个插件按需启动独立进程，加载打包后的 JavaScript；不提供 Node.js、任意网络、文件或命令执行接口。宿主通过受控消息通道提供异步能力。设置内存、执行超时、并发限制，超时可终止进程。进程隔离本身不是操作系统安全沙箱；不可信插件需进一步沙箱化。

事件区分两类：界面通知（可丢失、重新打开时查询状态）和任务派发（持久化、需确认）。禁止用普通 WebView 广播事件代替可靠调度队列。

生命周期建议：install / enable / activate / deactivate / disable / uninstall；后台处理器通过清单声明，Worker 启动时注册函数，宿主验证 handler 名称与清单一致。

# 05 / 中间件与本地文件能力

连接中心统一管理 connectionId、环境标签、驱动类型、主机、端口、连接参数和凭据引用。插件只获得授权连接的标识，不直接读取密码。凭据存入系统密钥库，SQLite 仅保存引用；连接池按连接配置与身份隔离，限制并发、空闲时间和查询超时。

## MySQL / PostgreSQL

sqlx：参数化查询、分页或流式读取、事务句柄；默认只读数据库账号，写操作单独授权。

## Redis

redis：按命令白名单授权，使用 SCAN 增量遍历；限制批量与响应体积，禁止默认开放危险管理命令。

## Kafka

rdkafka：按主题授权生产与消费，限制消息大小、消费时长；明确消费组、偏移量提交策略及重试语义。

## Elasticsearch

elasticsearch 客户端或 reqwest：限定集群、索引与操作；使用分页或游标，禁止默认开放集群管理。

以上为候选 Rust 库，具体版本、认证方式、集群兼容性和原生构建依赖需在原型阶段验证。SQL（Structured Query Language）只读不能仅依靠字符串判断，必须由数据库账号和服务端权限兜底。Kafka 写入、数据库变更等高风险操作需要独立授权与审计。

host.call("mysql.query", {  
connectionId: "reporting-readonly",  
statement: "SELECT id, amount FROM orders WHERE id \> ?",  
params: \[100\], limit: 1000  
})  
host.call("fs.writeText", {fileGrantId, relativePath, text})

文件服务：通过系统选择器授予文件或目录范围；后台任务使用持久授权引用。路径规范化、拒绝越界和符号链接逃逸，注意检查与打开之间的竞态；限制文件大小，支持流式读写、临时文件加原子替换。插件私有目录与用户授权目录分开。大结果通过受控文件句柄或分页返回，不把整个结果塞入桥接消息。

# 06 / 持久化定时调度

宿主使用 Tokio 驱动调度循环，SQLite 持久化任务定义和执行记录；Cron 表达式解析库可选 cron，具体语法与时区行为需验证。支持一次性时间、固定周期和 Cron 日历计划。调度器不运行插件代码，只创建执行实例。

// Plugin registers a durable schedule  
await host.call("schedule.upsert", {  
key: "daily-report",  
handler: "generateReport",  
trigger: {type: "cron", expression: "0 0 9 \* \* \*",  
timezone: "Asia/Singapore"},  
payload: {connectionId: "reporting-readonly"},  
misfire: "fireOnce", overlap: "skip",  
timeoutMs: 120000, maxRetries: 2  
});

约定示例使用六字段 Cron（秒、分、时、日、月、星期）；每天当地时间 09:00。固定周期定义为按计划时间推进，而非上次完成时间；存储绝对时间，保留原时区。夏令时重复或缺失时刻需制定明确策略。

调度流程：扫描到期任务 → 在同一数据库事务中创建唯一执行记录并推进 next_run_at → 队列领取并设置租约 → 启动或复用 Worker → 派发 handler → 确认成功或失败 → 持久化结果 → 向界面发送状态通知。

// worker/index.js: proposed runtime contract  
export async function generateReport(ctx, payload) {  
const rows = await ctx.host.call("mysql.query", {  
connectionId: payload.connectionId,  
statement: "SELECT COUNT(\*) AS total FROM orders",  
params: \[\]  
});  
await ctx.host.call("storage.set", {  
key: "lastReport", value: rows  
});  
return {status: "ok"};  
}

ctx 包含 runId、scheduledAt、attempt、取消信号与宿主接口。Worker 的成功返回即执行确认；界面可订阅 schedule.run.finished，也可查询历史。任务处理器必须可在无窗口状态下运行。

# 07 / 调度可靠性与数据模型

交付语义采用至少一次执行，不承诺跨数据库、Kafka 和文件系统的严格恰好一次。唯一键防止重复创建同一计划实例；进程在外部写入后、确认前崩溃仍可能重试。插件必须使用业务幂等键、唯一约束或外部系统事务机制。

默认策略：同一任务不重叠（skip）；错过计划合并为一次（fireOnce）；失败指数退避并限制次数；超时先请求取消，再终止 Worker。外部写操作结果不明时标记 unknown，不自动重试非幂等写入。恢复时扫描过期租约，按策略重新排队。

桌面关闭窗口但托盘常驻时调度继续；完全退出、休眠、关机期间无法执行。恢复时应用 misfire 策略。若要求全天候运行，拆分独立服务并使用系统服务管理器；机器断电仍无法运行，需要远程执行节点。

plugins：id, active_version, state, manifest, installed_at

plugin_grants：plugin_id, permission, resource_ref, scope

connections：id, driver, config, secret_ref, environment

schedules：id, plugin_id, key, handler, trigger, timezone, payload, next_run_at, enabled, policy

job_runs：id, schedule_id, scheduled_at, plugin_version, state, attempt, lease_until, result_ref, error

plugin_kv / audit_log：插件私有键值；操作主体、资源、时间、结果及关联请求标识

数据库约束：schedules 的 (plugin_id, key) 唯一；job_runs 的 (schedule_id, scheduled_at) 唯一。执行状态 queued → running → succeeded / failed / cancelled / unknown；可重试失败回到 queued。采用单实例宿主或数据库事务领取机制防止双重派发。

调度管理界面提供启停、立即运行、下次触发时间、执行历史、错误详情和取消。插件卸载后任务停止且历史可保留；重新安装不自动恢复旧授权。

# 08 / 安全、工程结构与验收

安全基线：Tauri Capabilities 限制插件窗口只访问受控桥接命令；宿主高权限命令仅主窗口可用。自定义协议逐请求验证资源归属，禁止外部导航，设置 CSP（Content Security Policy）限制脚本和网络来源；不能假设 WebView 自动隔离所有插件。插件包签名与摘要验证、解压限额、路径检查、敏感日志脱敏、生产环境写入二次确认。

workspace/  
apps/desktop/ \# Tauri shell  
crates/plugin-core/ \# manifest / contracts  
crates/plugin-manager/ \# install / lifecycle  
crates/host-bridge/ \# authorization / dispatch  
crates/connectors/ \# mysql / pg / redis / kafka / es  
crates/file-service/ \# scoped access  
crates/scheduler/ \# persistent jobs  
crates/worker-runtime/ \# supervisor / JS worker  
crates/storage/ \# SQLite / migrations  
packages/plugin-sdk/ \# TypeScript contracts  
plugins/daily-report/ \# reference plugin

实施顺序：① 本地插件安装、卸载、动态窗口与桥接；② MySQL、文件授权、凭据与连接中心；③ Worker、持久化调度、恢复和任务中心；④ Redis、PostgreSQL、Kafka、Elasticsearch；⑤ 签名分发、跨平台打包与安全加固。

验收标准：不重编译宿主即可安装新工具；卸载后入口和调度消失；关闭插件窗口仍能执行日报；重启后计划恢复且无重复创建；越权连接和文件访问被拒绝；超时 Worker 可终止；中间件断连不导致宿主崩溃；升级失败可恢复旧版本。

# 参考资料与待验证项

\[1\] https://github.com/rubickCenter/rubick

\[2\] https://rubickcenter.github.io/docs/core/index.html

\[3\] https://rubickcenter.github.io/rubick/api/

\[4\] https://v2.tauri.app/reference/javascript/api/namespacewebview/

\[5\] https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html

\[6\] https://v2.tauri.app/reference/config/

本文未逐行审计 Rubick 源码，也未编译原型。跨平台来源隔离、Worker 异步桥接、密钥库与 Kafka 原生依赖为优先验证项。
