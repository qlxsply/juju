# JuJu 密码本开发计划

状态：Windows 首版已接入，待完整人工验收。功能与验收以[需求规格](README.md)为准。

## 当前实现

| 目录或入口 | 职责 |
| --- | --- |
| [library](../../src/tools/vault/library/) | 统一的密码本列表、新建、解锁和管理对话框 |
| [storage/registry.ts](../../src/tools/vault/storage/registry.ts) | 识别 `version`，区分默认新建格式和已有文件的格式。未知版本禁用打开，保留原件 |
| [storage/v1](../../src/tools/vault/storage/v1/) | 文件结构、固定历史类型、字段顺序、算法和参数、密文编码、校验与业务模型转换 |
| [domain](../../src/tools/vault/domain/) | 条目、账号、属性、引用、状态流转、隐藏投影、复制范围与排版 |
| [session/documents.ts](../../src/tools/vault/session/documents.ts) | 打开与关闭、改密、临时显示、已提交草稿和保存。整个会话沿用打开时选择的格式 |
| [Vault.tsx](../../src/tools/vault/Vault.tsx) | 列表与打开页面切换，协调设置、关闭守卫、选择和编辑 |
| [ClassicView](../../src/tools/vault/views/classic/ClassicView.tsx) 和 [共享组件](../../src/tools/vault/components/) | 当前双栏布局、条目列表、属性展示和编辑。布局与文件版本独立 |
| [受保护文档 SDK](../../src/sdk/protected-documents.ts)、[密码学 SDK](../../src/sdk/crypto.ts) | 会话内的文件、密钥句柄、批量加解密、认证及剪贴板接口 |
| [Rust 宿主](../../src-tauri/src/protected/) | 窗口与实例授权、资源限制、密钥管理、算法执行、文件条件提交、剪贴板及系统事件 |

### 打开和保存

1. 列表只展示公开信息。工具按文件名读取 UTF-8 文本，解析后核对 UUID。未经解锁的公开信息不能作为已通过完整性校验的数据。
2. 用户输入密码后，以文件名、磁盘摘要和锁定策略建立原生会话。原生会话只表示资源归属；密码验证、整本认证和结构校验全部成功后才打开页面。失败释放会话及密钥。
3. V1 将字段名称和属性元数据解密为业务模型。加密且隐藏的值只检查空值状态并保留密文引用；编辑保留、改密及复制可由原生端处理密文。未加密值以及用户选择显示的内容会在 WebView 中出现，禁止把它们交给日志或浏览器存储。
4. 仅主动保存时编码候选文件并重新解码验证。未完成的提交以独立用途密钥加密，宿主按路径和原始摘要暂存到进程内存。原生写入复用 `verified_replace`，在替换前核对磁盘内容和临时文件字节。出现冲突不得重试覆盖。完成提交后移除暂存。
5. 关闭、重载或系统锁定时释放句柄。`protected:closed` 仅通知所属窗口，旧句柄的请求不可访问新会话。应用退出不会保留内存草稿。

### V1 兼容约定

文件结构见[需求规格第 6 节](README.md)。V1 的 Argon2id 输出使用 HKDF-SHA256，以文件 UUID 的 16 字节为盐，文件密钥用途为 `verification-v1`、`data-v1`、`integrity-v1`。`draft-v1` 仅用于内存草稿。密文格式为 `1:Base64(随机数):Base64(密文及标签)`。验证文本的关联数据为文件 UUID 字节；字段的关联数据为紧凑 JSON 数组 `[1, 文件 UUID, 条目 UUID, 账号 UUID, 从零开始的位置, "name" 或 "value"]` 的 UTF-8 字节。

整本 HMAC-SHA256 认证紧凑 JSON 数组，依次为 `"juju-vault"`、`1`、`id`、`name`、`icon`、`color`、`created`、`updated`、`description`、`hint`、`salt`、`verification`、`payload`。嵌套对象按 [schema.ts](../../src/tools/vault/storage/v1/schema.ts) 声明顺序重建，空 `fieldOptions` 省略。禁止用输入文件的键顺序代替协议顺序。

### 后续扩展

- 新增不兼容格式时在 `storage/` 下增加独立目录，实现 [VaultFormat](../../src/tools/vault/storage/types.ts) 并注册。保留旧读取器及原格式保存、改密路径。调整新建模板不能缩小历史文件的合法范围。
- 新格式若需要尚未支持的算法，在原生密码学模块增加通用算法，再通过 SDK 提供。文件内容不能自行决定算法、参数或路径权限。当前授权仅限 `vault/main`；其他工具接入前须单独审核窗口和资源隔离。
- 页面改动优先复用现有组件。需要并存的布局再增加 `views/` 子目录，复用会话和业务操作。文件中不写页面偏好。
- 在隔离目录用旧实现产生的固定虚构样本验证新实现读取、保存和旧实现重开；覆盖明密文混合、引用、三种状态、换密、冲突、损坏、重复键和未知版本。工具脚本和样本按仓库约定放在 `scripts/local/`。自动检查不能代替人工签收。

<details>
<summary>历史设计草案（已归档，以下接口、版本及交互不作为当前实现依据）</summary>

**Vault 启动无需密码。主密码只用于打开对应的密码本及该本规定的复验操作。** 不建设工具级安全会话管理，不增加登录、会话续期或工具解锁接口。启动只读取公开目录信息，用户主动打开某一本时才验证该本密码。

Rust 提供受保护文档、敏感剪贴板和可验证文件提交。Vault 在 TypeScript 中定义账号模型、模板和交互，在工具目录内维护随构建注册的格式与保护规则。Rust 根据这些规则执行涉及明文、授权和持久化的操作。新增加密笔记工具时可以换一份规则；只需要安全复制的工具可以单独使用剪贴板能力。

第一条可交付路径：直接进入列表 → 新建一本并设置主密码 → 保存一个账号 → 关闭该本回到列表 → 主动打开该本并验证密码 → 复制一个字段 → 在其他应用粘贴 → 到期清除。

| 用户动作 | 页面行为 | 宿主行为 |
| --- | --- | --- |
| 启动、关闭后再次进入 Vault | 显示列表，即使仅一本也只选中，不弹密码框 | `list` 仅返回公开头，不派生密钥 |
| 新建密码本 | 设置并确认该本主密码 | `create` 成功后直接返回新文档句柄 |
| 打开已有密码本 | 在选定目标后输入该本密码；取消返回列表，失败可重试 | `open` 验证密码、文件完整性及结构，全部通过才返回文档句柄 |
| 读取、编辑、保存 | 正常操作不重复输密，高风险项按需求复验 | 使用本次打开的文档句柄，密钥只留在 Rust |
| 锁定、关闭或切换 | 关闭后回列表；切换再打开目标本。取消关闭保留原本 | `close` 释放当前文档及密钥，旧请求失效；再次打开同一文件也必须重新验证 |

## 1. 需求分工

| 需求 | 工具内 TypeScript / React | Rust 通用能力与必须复核的条件 |
| --- | --- | --- |
| §2 组织与字段 | 分组、条目、账号、用途、默认身份、模板映射、排序、继承、引用、状态、校验与删除确认。复制记录重建 UUID 和内部引用 | 校验受保护记录树的 ID、父子关系、类型、引用和权限；源值与引用取更严格策略。复制记录在宿主内复制受保护值，按新身份重新加密 |
| §3 复制 | 选择范围、提示停用状态、显示数量、确认、重新输密、倒计时和立即清除 | 从当前已保存快照解析选择，独立计算数量与验证要求，按受信格式拼接，直接写 Windows 剪贴板；宿主拥有清理任务 |
| §4 主密码 | 非空及两次输入一致、第三次失败后显示提示、删除二次确认 | 限制同时验证数，校验非空、改密差异和授权，派生及清除密钥；独立处理提示，区分验证失败和文件错误 |
| §5.1 密码本关闭 | 关闭守卫、草稿编辑、隐藏临时明文、丢弃过期响应 | 仅对已打开的文档管理密钥；监听系统和 WebView 生命周期，清理、加密暂存草稿，协调关闭与提交 |
| §5.2 界面 | 密码本列表、打开对话框、三栏布局、编辑页、Ju 控件、键盘导航、快捷键、遮挡、禁止默认复制和拖出 | 只下发必要投影；限制单值查看；检查原生菜单、WebView2 默认操作及权限能否绕开受控复制 |
| §5.3 复制密码本 | 提交副本名称、当前主密码及两次新主密码 | 复验原本，使用新 UUID 和盐重新加密并验证副本 |
| §6 文件协议 | 工具拥有版本定义、公开字段表、业务序列化规则、格式样本与将来的迁移 | 使用成熟库完成派生、认证加密、完整性校验、严格解析及资源限制。页面不持有密钥或整本明文 |
| §7 保存与恢复 | 构造变更、展示冲突、备份影响、改密风险和恢复选择 | 核对原始字节版本，回读验证后原子提交，核实不确定结果；外部选择、备份、恢复只处理已验证的加密原件 |
| §8 集成 | 清单、工具设置、SDK 调用、虚构数据预览 | 权限注册、命令鉴权、定向事件、日志白名单。不给 QuickJS 开放文档句柄 |

### 现有实现与缺口

- 复用[清单生成流程](../development.md#new-tool)、[窗口实例](../../src-tauri/src/windows/window_operations.rs)、[关闭守卫](../../src/sdk/windows/tool-close.ts)和[设置声明](../development.md#config)。`vault` 只开 `main`，1160 × 716，`ready: ["guard"]`，不开预热、后台和自动回收。工具关闭成功即释放已打开的密码本，即使窗口被保留也回到列表；已显示窗口重复唤起只聚焦。实例未变也可能发生页面重载，需要识别页面代次。
- [文档层](../../src-tauri/src/filesystem/tool_documents.rs)已有工具目录、路径检查、16 MiB 上限和原始字节 SHA-256 修订标识。[条件写入](../../src-tauri/src/filesystem/file_io.rs)已有同路径协调、独占临时文件、刷盘、二次比对和替换。扩展其提交前回读验证及结果核实，避免另建写入器。普通文档接口会将全文交给页面，受保护文档改为按需读取。
- [文本剪贴板](../../src/sdk/system/clipboard.ts)使用 `navigator.clipboard.writeText`，[文件复制](../../src-tauri/src/filesystem/tool_file_transfer.rs)发布文件列表。两者均缺少敏感文本的所有权、排除标记和定时清理。保留普通复制语义，新增独立受控入口。
- 复用 [IPC 适配器](../../src/services/tauri/invoke.ts)、[错误模型](../../src/sdk/errors.ts)和[追踪设施](../../src-tauri/src/logging/mod.rs)。适配器会把异常交给诊断，文件层有底层错误日志；敏感路径要在产生诊断前筛选，包括反序列化失败和临时文件清理失败。

## 2. 原生接口与权限

### 已接入的接口

实际类型以 [SDK](../../src/sdk/protected-documents.ts) 和 [Rust Request 枚举](../../src-tauri/src/protected/mod.rs) 为准。工具使用 `documents` 的类型化方法。宿主只注册一个 `protected_document` 命令，参数为 `{ instance, documentHandle?, diskRevision?, request: { op, ... } }`，`op` 为下表所列操作。单一入口统一核验调用窗口、实例、文件版本和权限。`void` 返回 `null`，固定错误码映射到 SDK 的 `DocumentError`。当前只允许 `vault/main`；新增调用方必须审核权限、加入对应规则并隔离文档状态。

| 操作 | 参数与返回值 |
| --- | --- |
| `list` / `create` / `open` | 列表返回 `Entry[]`；创建传公开头、说明、主密码及确认、提示和策略；打开传 `id`、`diskRevision`、密码和策略。成功返回 `Opened`，含 `documentHandle`、版本和遮挡后的 `Content`。输错返回 `{failed:true,hint}` |
| `resetFailures` / `close` / `policy` | 清空当前尝试、释放文档、更新已保存策略；返回 `null`。不签发工具级凭据 |
| `search` / `reveal` | 查询文本返回匹配节点 UUID 列表；字段 ID 和必要的复验密码返回单个可临时显示的字符串 |
| `stage` / `resumeDraft` / `discardDraft` / `save` | 编辑传完整 `Content` 投影和递增 `sequence`。未编辑的隐藏值通过 `retain` 标识原字段。恢复返回遮挡投影与序号；保存传已暂存序号，返回更新后的 `Opened` |
| `prepare` / `publish` / `cancel` | `Selection` 返回 `{plan,summary}`；发布传一次性计划、确认结果、有效期及必要的密码，返回 `Receipt`。取消废弃计划 |
| `clear` | 按操作标识清除，返回 `cleared`、`replaced` 或 `cleanupFailed`。清理结果通过 `sensitive-clipboard:changed` 通知 |
| `duplicate` | 传 `name`、`current`、`password`、`repeat`，生成独立加密副本，原本保持打开，返回 `null` |
| `updateHeader` / `changeHint` / `rekey` / `verify` / `remove` | 修改公开头或提示返回更新的 `Opened`；修改主密码、验证及删除成功返回 `null`。关闭事件为 `protected:closed` |
| `backup` / `chooseSource` / `inspect` / `restore` | 原生对话框选择来源或目标。来源选择仅返回公开信息及一次性票据，核对版本并验证主密码后返回 `Transfer`。恢复传计划 ID、目标密码及是否另存，完成后回到列表 |

原草案将受保护记录树和文件协议放在宿主内，现已迁至工具目录。

V2 采用 Argon2id（64 MiB、3 次、并行度 1），HKDF-SHA256 使用文件 UUID 字节作盐，分别派生 `verification-v1`、`data-v1`、`integrity-v1`。认证输入为按 Rust 结构字段声明顺序序列化的紧凑 UTF-8 JSON，整本 HMAC-SHA256 输入依次为格式、版本、UUID、公开头、修订号、加密参数和载荷组成的数组，提示独立认证。磁盘布局见[存储格式](README.md)。内部密文编码为 `1:Base64(随机数):Base64(密文及标签)`。格式调整需先评审版本、固定样本和文件恢复路径。

### 设计阶段接口草案

以下类型块展示原方案的操作划分，供评审对照。实际接入请使用上表和 SDK。


### 2.1 注册与请求上下文

按[宿主扩展规范](../development.md#rust)在构建时登记允许的工具、视图、操作和文档规则。建议工具目录增加 `protected-document.json`，由构建脚本校验，生成 Rust 静态注册表和 TS 类型常量。权限来自宿主审核的允许列表，工具自声明不能提权。规则不进入启动器摘要。首版只登记 `vault/main`，其他工具按需单独授权。

```ts
type Id = string
type Handle = string
type Version = { documentId: Id; revision: number; diskRevision: string }
type Call = { instance: string; requestId: Id }
type DocumentCall = Call & { documentHandle: Handle; version: Version }
type Secret = string
type Policy = { lockOnBlur: boolean; lockOnMinimize: boolean }
type Reason = "manual" | "switch" | "close" | "exit" | "disable" | "reload"
  | "crash" | "systemLock" | "sleep" | "userSwitch" | "blur"
  | "minimize" | "conflict" | "rekey" | "lost"
type Failure = {
  code: "invalidInput" | "conflict" | "busy" | "stopped" | "timeout"
    | "outcomeUnknown" | "operationFailed"
  message: string
  retryable: boolean
  reason: "denied" | "expired" | "verificationFailed" | "invalidFormat"
    | "unsupportedVersion" | "integrityFailed" | "limit" | "changed" | "io"
    | "randomUnavailable" | "clipboardBusy" | "protectionUnavailable"
    | "cleanupFailed" | "commitUncertain" | "cancelled"
}
```

- `Id` 为 UUID；`Handle` 为宿主生成的不可预测、不透明、限用途句柄。`revision` 为文件内非负安全整数；`diskRevision` 为读取原始字节的 SHA-256 十六进制值，包含 BOM 的差异。两者都校验。`Secret` 标注敏感输入，不意味着 JS 字符串可可靠擦除。
- SDK 直接使用现有窗口实例发起 `list` 等请求。宿主从实际 `WebviewWindow` 和注册表核对工具、视图与实例，在原生端跟踪主文档导航代次。刷新开始、渲染进程丢失或窗口销毁时关闭相应文档，取消未完成的打开请求，不靠 `beforeunload`。拒绝非应用来源、其他窗口、后台、旧代次和过期句柄。
- `source` 只定位文件，不能读取业务内容。只有 `create` 或 `open` 成功才分配新的 `documentHandle`，指向 Rust 内存中的已打开文档，绑定窗口实例、导航代次、文档 UUID 和版本。关闭即释放，不持久化。Vault 限制同时最多打开一本、执行一个验证任务；切换前先完成关闭，取消或迟到的验证结果不能重新打开文档。
- 每项请求绑定调用者、操作及 `requestId`。阻塞工作移出 UI 线程；在返回明文、进入提交和发布剪贴板前重新检查文档句柄和版本。重复提交仅返回已知非敏感结果或拒绝，不重放明文或重复复制。
- `Failure` 扩展现有错误详情，SDK 保留 `reason`。`message` 只用固定文案。`outcomeUnknown` 禁止自动重试。日志仅保留需求 §8 允许的事件、阶段、结果码、耗时、数量和既有追踪编号；日志 `sessionId` 与授权句柄无关。禁止记录完整异常、参数、路径、句柄和内容。

### 2.2 文档规则与数据投影

公共层只认识节点、属性、引用、保护等级和操作。以 Vault 为例：根节点为密码本，分组可选，条目下有账号；公共属性挂条目，字段挂账号。每个可操作属性均有稳定 ID。字段的业务角色与输入控件类型分开，例如交易密码和登录密码均使用密码控件，但授权要求不同。

```ts
type Rule = {
  role: string; kinds: string[]; storage: "public" | "structure" | "encrypted"
  display: "visible" | "partial" | "masked"; searchable: boolean
  copy: "never" | "normal" | "reauth"; reveal: "never" | "normal" | "reauth"
}
type Profile = {
  format: string; version: number; suffix: string; verificationText: string
  nodes: { kind: string; parents: string[]; roles: string[] }[]
  rules: Rule[]; batchUnit: string; reauthMultiple: boolean; reauthRoot: boolean
  layout: { kind: string; collection: string; order: number; countAs?: string }[]
  output: { role: string; label: string; overrides?: string;
    mode: "value" | "relationLabel" | "omit"; warningValues?: Record<string, string> }[]
}
type Protection = { hidden: boolean; searchable: boolean; reauth: boolean }
type Field = {
  id: Id; role: string; kind: string; label: string; protection: Protection
  reference: Id | null; display: string; empty: boolean
}
type Row = { id: Id; parent: Id | null; kind: string; fields: Field[] }
type Input = { type: "literal"; value: string | boolean | string[] }
  | { type: "reference"; source: Id } | { type: "retain"; source: Id }
type Change =
  | { op: "putNode"; id: Id; parent: Id | null; kind: string; position: number }
  | { op: "putField"; node: Id; position: number; field: Omit<Field, "display" | "empty" | "reference">; input: Input }
  | { op: "remove"; id: Id }
  | { op: "duplicate"; id: Id; target: Id; ids: Record<Id, Id> }
```

`Profile` 是构建输入，不能由 IPC 传入。首版使用有限的声明表，支持父子关系、角色、公开范围、批量计数单位和风险下限。模板、默认账号选择、状态文案和布局留在 TS。格式专有的字段映射、顺序、固定输出标签、覆盖关系、排除项与状态分类也在工具规则文件中声明，由构建期校验并生成静态表；不执行工具脚本，不接受页面提交的输出格式或权限结论。首批样本先验证这些表能表达整本加密和四种复制范围。

- 只有明确允许的值可直接显示；`display` 其余情况只含局部遮挡或固定掩码。列表不带原值、密文或索引。`retain` 用于未修改值和解绑保留，仅允许原字段或原引用的有效源，禁止借此把秘密转入可见字段。重新分类、复制和修改引用不能降低原有保护；敏感降级首版拒绝。用户新增角色使用已注册的自定义字段规则。
- Rust 校验最终变更集，拒绝重复 ID、悬空、越界、循环和类型不符；引用链取最严显示、复验要求及搜索和复制许可的交集。业务值按字符串保真，禁止自动裁剪或数值转换。`false`、`"0"` 和纯空白都有效。无关的模板字段继续保留。

### 2.3 受保护文档 API

```ts
type Header = { documentId: Id; name: string; icon: string; color: string;
  privacy: "standard" | "private"; revision: number }
type Entry = { source: Handle; title: string; diskRevision: string;
  header: Header | null; state: "unverified" | "invalid" | "unsupported" }
type Opened = { documentHandle: Handle; version: Version; header: Header;
  draftAvailable: boolean; hintDamaged: boolean }
type PasswordPair = { password: Secret; repeat: Secret }
type Saved = { version: Version; header: Header }
type Draft = { sequence: number; changes: Change[] }
type ProtectedDocuments = {
  list(q: Call): Promise<Entry[]>
  create(q: Call & PasswordPair & { header: Omit<Header, "documentId" | "revision">;
    hint: string | null }): Promise<Opened>
  open(q: Call & { source: Handle; diskRevision: string; password: Secret }): Promise<Opened>
  hint(q: Call & { source: Handle }): Promise<{ state: "none" | "damaged" } | { state: "ok"; text: string }>
  cancelOpen(q: Call & { openRequestId: Id }): Promise<void>
  close(q: Call & { documentHandle: Handle; reason: "manual" | "switch" | "close" }): Promise<void>
  rows(q: DocumentCall & { parent: Id | null; offset: number; limit: number }): Promise<Row[]>
  search(q: DocumentCall & { text: string; roles: string[] }): Promise<Id[]>
  reveal(q: DocumentCall & { field: Id; password?: Secret }): Promise<{ value: string; validMs: number }>
  stage(q: DocumentCall & Draft): Promise<{ sequence: number }>
  resumeDraft(q: DocumentCall): Promise<{ sequence: number; preview: Row[] }>
  discardDraft(q: DocumentCall): Promise<void>
  save(q: DocumentCall & { sequence: number }): Promise<Saved>
  updateHeader(q: DocumentCall & { changes: Partial<Pick<Header, "name" | "icon" | "color" | "privacy">> }): Promise<Saved>
  changeHint(q: DocumentCall & { password: Secret; hint: string | null }): Promise<Saved>
  rekey(q: DocumentCall & { current: Secret; next: PasswordPair; hint?: string | null }): Promise<void>
  verify(q: DocumentCall): Promise<{ version: Version; hintDamaged: boolean }>
  remove(q: DocumentCall & { password: Secret; confirmed: true }): Promise<void>
  reconcile(q: Call & { operation: Id }): Promise<"committed" | "unchanged" | "unknown">
}
```

1. `list` 只扫描当前业务根下登记的文件，标题和公开头未认证，按不可信文本显示。`source` 绑定文件和页面。新建由宿主分配 UUID，禁止覆盖。新建及改密按 Unicode 码点至少 12，建议 16，精确保留输入。`open` 每次要求密码。`cancelOpen` 按原请求 ID 取消验证，若恰好完成则只关闭该请求打开的文档。只有 `verificationFailed` 计入当前打开对话框的连续失败；第三次后允许请求 `hint`，切换、关闭和成功时清零。损坏提示独立报告。固定内置版本密钥只提供遮掩，不能用来保护秘密。
2. `Policy` 读取已提交工具配置，仅在打开文档期间生效。不设空闲计时，默认失焦和最小化不关闭。失焦、切换记录或 10 秒到期清除临时显示，迟到的 `reveal` 结果按文档句柄、版本、选中项和焦点代次丢弃。编辑已有秘密默认留空保留；需要查看时走同一复验。
3. `stage` 在编辑过程中提交完整变更集，递增序号覆盖旧草稿，原生立即用进程内独立临时密钥加密，绑定工具、文档和磁盘版本。锁定时销毁解锁密钥，仅保留加密草稿及其受限恢复能力；再次验证同本同版本才可恢复，返回遮挡预览，后续编辑可保留草稿内值。显式放弃、提交成功或退出销毁草稿和对应密钥。强制锁定不等待 IPC；尚未到达宿主的输入无法保证恢复，界面区分待暂存与已暂存，验收快速输入后立即锁屏。
4. `save` 只提交已确认序号。更新公开头、改提示、改密和删除前先处理未决草稿。每次成功写入更新版本、失效所有旧计划；改密和删除成功还要锁定。改密前先清剪贴板，验证旧密码及新密码不同，重新派生、全量重写、用新密码重开验证。说明旧备份仍接受旧密码。删除核对版本并二次确认，说明独立备份保留。
5. 手动关闭或切换先走保存、放弃、取消，取消不调用 `close`。强制锁定、禁用完成、退出和页面丢失由 Rust 自行处理，先使文档句柄失效，再清理剪贴板、密钥、索引和缓冲区。尚未提交的写入取消，已进入原子提交的只做必要收尾。`close` 可重复执行，不依赖磁盘版本一致。用 `emit_to` 定向发送 `protected:closed {instance, documentHandle, reason}`；即使事件丢失，旧句柄仍无法访问。UI 仅在事件或 `stopped` 对应当前文档时清空敏感状态并返回列表。

### 2.4 复制

```ts
type Ttl = 5 | 10 | 15 | 20
type CopySelection = { type: "field"; field: Id }
  | { type: "batch"; root: Id; includeNodes?: Id[]; includeFields?: Id[]; excludeHighRisk: boolean }
type Plan = { plan: Handle; counts: Record<string, number>; fields: number;
  highRisk: number; warnings: Record<string, number>; confirm: boolean; reauth: boolean }
type Receipt = { operation: Handle; ttlSeconds: Ttl; remainingMs: number }
type ClipState = "cleared" | "replaced" | "cleanupFailed"
type ProtectedCopy = {
  prepare(q: DocumentCall & { selection: CopySelection }): Promise<Plan>
  publish(q: DocumentCall & { plan: Handle; confirmed: boolean; password?: Secret; ttlSeconds: Ttl }): Promise<Receipt>
  cancel(q: DocumentCall & { plan: Handle }): Promise<void>
}
type SensitiveClipboard = {
  clear(q: Call & { operation: Handle }): Promise<ClipState>
  status(q: Call & { operation: Handle }): Promise<{ state: "active"; remainingMs: number } | { state: ClipState }>
}
```

- `protected_copy_prepare` 只接受标识和缩小范围的选择。未传列表表示全选，空列表拒绝。根为账号、条目或整本；整本从原始快照展开，不受搜索结果影响。只遍历当前业务数据，排除提示、内部字段、草稿、历史和回收站。按注册规则计算条目数、账号数、字段数、风险与异常状态数量。单值普通复制可直接发布；批量必须确认；高风险、条目多账号及整本必须当次复验，整本缩小范围也不降级。停用、注销、过期额外提示。禁止整本快捷键。
- `plan` 绑定准确范围、策略、版本和所有者，单次消费；新选择撤销旧计划，取消不触碰剪贴板。`publish` 再核对磁盘与授权，按显示顺序解析继承、覆盖、关联说明和多行缩进，单值保留原样。全部解密、编码、内存分配和保护格式准备成功后才发布。拒绝无法无损表示的内容（如嵌入 NUL），任何阶段都不分批发布。只返回 `Receipt`。页面确认表示交互完成，不能作为跳过原生复验的依据。
- Vault 已存值只能走计划接口；表单、右键和快捷键统一调度，主密码框只允许粘贴。
- 原生进程串行管理当前剪贴板操作。写入前准备 `CF_UNICODETEXT`、随机私有标识和历史、云同步排除格式（`CanIncludeInClipboardHistory`、`CanUploadToCloudClipboard` 均为零）。独占打开后先安装保护与标识，最后放文本；不能保护就不放明文。记录发布序列号，实测关闭剪贴板后的序列变化。Windows 多格式写入无事务；`EmptyClipboard` 后发生系统失败可能使原内容丢失，禁止缓存旧内容回填。准备失败和取消必须保持原内容。
- 成功写入起按配置计时，默认 20 秒，读取不续期。立即清除、到期、锁定、关闭、系统事件共用同一清理函数，在一次 `OpenClipboard` 中比对操作标识及序列号才清除；有新内容即失效，不读取文本。占用时有限重试，失败定向通知 `sensitive-clipboard:changed {instance, operation, state}`，页面消失由宿主告警“剪贴板可能仍含敏感内容，请手动清除”。恢复后仍要复核归属。无法撤回第三方副本或保证进程被强杀后清除。

### 2.5 文件与恢复

```ts
type RestorePlan = { plan: Handle; incoming: Header; existing: Entry | null;
  sourceTitle: string; targetTitle: string }
type Transfers = {
  chooseSource(q: Call): Promise<Entry | null>
  inspect(q: Call & { source: Handle; password: Secret }): Promise<RestorePlan>
  restore(q: Call & { plan: Handle; target: "new"; confirmed: true }
    | Call & { plan: Handle; target: "replace"; confirmed: true; current: Secret }): Promise<Entry>
  backup(q: DocumentCall): Promise<{ saved: boolean }>
}
```

外部文件通过原生选择器签发单次、限方向的句柄，取消返回 `null`。打开外部文件先验证再纳入受管目录，恢复后回到列表。`inspect` 要求先关闭当前密码本，在隔离上下文验证来源，销毁临时密钥，仅保留加密快照和目标预期版本。`restore` 复核来源与目标，UUID 冲突禁止静默覆盖，覆盖还需验证目标主密码。损坏原件不能验证时，仅允许把已验证备份恢复到用户选择的空位置，保留原件；不改写密文内 UUID。`backup` 核实当前原件后逐字节复制并回读，取消返回 `saved: false`。均不提供明文导出或任意路径读写。

**Rust 内部接口**（示意，类型仅在宿主可见）：

```rust
trait VerifiedStore {
    fn commit(&self, target: &ScopedFile, expected: Option<&[u8]>,
        candidate: &[u8], verify: &mut dyn FnMut(&[u8]) -> Result<(), StoreError>,
        permit: &CommitPermit) -> Result<CommitReceipt, StoreError>;
}
```

`ScopedFile` 为宿主解析的受限文件，`None` 仅新建；`CommitPermit` 绑定请求和撤销状态，`CommitReceipt` 含操作 ID 与新磁盘版本。验证回调只接收回读字节，不重入文件锁。普通配置快照、证书包也能使用此提交机制。受保护路径在普通读写、批量提交、移动、删除、文件复制及后台入口统一隔离，防止跳过验证。

1. `<实际业务根>/tools/vault/<UUID>.vault.json`，业务根变更下次启动生效，不自动搬迁。接受 UTF-8 有无 BOM，写入无 BOM、两空格缩进。先按现有 16 MiB **成品**上限验证容量，另限制输入深度、节点数、派生资源和复制内存，实测后冻结。拒绝重复键、未知版本、非法参数和重定向路径。
2. 按需求 §6 固化 V2 协议样本：`juju-vault`、Argon2id 初值 64 MiB / 3 / 1、32 字节随机盐、分用途 256 位密钥、XChaCha20-Poly1305 每次独立 24 字节随机数、Base64。验证文本 `JUJU_VAULT_VERIFICATION_V1`。先验证密码，再认证整本及结构；提示独立认证，损坏不阻止解锁。发布前单独评审并冻结派生用途、认证编码、字段上下文、公开元数据、顺序及提示排除范围，用跨设备固定样本验证。单文件无法检测完整旧版回滚。
3. 固定加密全部业务结构，公开信息见 §6.1。每次保存递增修订、重新随机加密。独占临时文件仅写加密成品，刷盘后重开，验证认证与逐项内容，再核对正式文件和提交许可，原子替换。改密用新密码独立验证。随机源、空间或验证失败保留原件。
4. 结果不明时以操作 ID 关联旧、新字节版本，`reconcile` 读取正式文件确认；均不符或进程重启缺少凭据时停止写入并重新验证文件。目录失效、外部删除或修改立即停止复制和写入。进程内锁不能排除外部程序竞争。

## 3. 实施顺序与交付条件

| 阶段 | 依赖与任务 | 完成条件 |
| --- | --- | --- |
| P0 接口与可行性 | 先定规则表、错误码、协议样本和权限矩阵；用虚构数据验证 Windows 剪贴板、多格式失败、导航代次、锁屏休眠通知和日志脱敏 | 能识别旧页面、保护失败不发明文、外部相同文本不误删；确定派生耗时、容量、重试预算和不支持环境的报错 |
| P1 原生基础 | P0 后实现公开头读取、按密码打开文档、文档关闭与密钥释放、文件验证提交、系统事件、敏感剪贴板和随机抽样。用独立笔记样本验证复用，不新增第二个产品 | Rust 定向测试覆盖错窗口、旧句柄、旧版本、并发验证、取消打开、提交不明和失败清理；公共 API 无业务名称依赖 |
| P2 首条完整路径 | P1 后接入清单、图标、权限、SDK、密码本列表、打开对话框、单账号编辑、加密保存和单字段复制 | Windows 真机覆盖零本、一本、多本启动均无密码提示，打开目标本才验证；检查关闭复用、重启和跨窗口隔离。JU-084–085、JU-090–094、JU-097–100 |
| P3 数据与操作 | P2 后完成全部模板、引用继承、批量确认、整本加密、草稿、应用设置与快捷键 | JU-086–089、JU-095–096、JU-104、JU-106–107；覆盖无账号、多个密码、只含空白、过期响应和输入法 |
| P4 文件维护与发布 | P3 后完成改密、提示、检查、备份、恢复、删除、冲突处理及界面适配 | JU-101–103、JU-105；再逐条执行 JU-084 至 JU-107，记录实际结果和遗留限制 |

**验证分层**：每阶段仅运行相关检查。清单用 `node scripts/build-builtin-tools.mjs --check`，TS 用 `pnpm typecheck` 和改动文件 ESLint，Rust 用 `pnpm rust:check` 和对应模块过滤测试。浏览器仅用虚构数据检查布局和交互。Windows 隔离业务根、独立样本、构建后静态资源验证原生行为；跨设备开本、系统历史与云排除、磁盘中断、锁屏休眠、奇偶尺寸和 100% / 125% / 150% DPI 均需人工记录。测试脚本、截图和临时数据放 `scripts/local/`。自动化通过不能代替人工签收。

**首版之外**：回收站、密码历史、自动备份、自定义模板、同本关联、重复及弱密码检查、到期提醒按 §9 分批评估。首版删除不可撤销，必须二次确认。未来历史与回收站须参与改密和完整性验证，并始终排除在普通复制之外。

</details>
