# juju

juju 是一个面向 Windows 的开源桌面工具箱。它提供一个可用键盘操作的启动器，把常用工具集中在独立窗口中；数据保存在本机，方便查看和备份。

> **项目状态：**当前已提供 ToTo 日程提醒、JSON 格式化和 MySQL 的主要功能。设计系统工作台用于展示界面组件。应用内更新和安装器发布流程已接入，但尚未完成真实 Release 及跨版本 Windows 桌面验收；请以实际 Release 中提供的文件为准。

## 一、使用 juju

### 功能

| 入口 | 用途 | 说明 |
| --- | --- | --- |
| [ToTo 日程提醒](docs/toto/README.md) | 记录事项、安排提醒和查看历史 | 支持快速新增、事项提醒、每日盘点与复盘 |
| [JSON 格式化](docs/json/README.md) | 本地 JSON 编辑、嵌套解析、序列化、文本与结构对比 | 支持大整数保真、重复键检测、自动保存、导入与复制 |
| [MySQL](docs/mysql-design.md) | 连接管理、结构备份与结构对比 | 支持预览、复制和导出 SQL |
| [密码本](docs/vault/README.md) | 本地加密管理账号、密码和密钥 | 每本独立主密码，支持敏感剪贴板自动清理与加密文件备份 |
| 设计系统工作台 | 查看 juju 的界面组件 | 面向设计和开发参考 |

启动器支持鼠标、方向键和工具单键；可在设置中调整工具顺序、启用状态、外观和快捷键。关闭启动器后后台托盘仍会运行；窗口销毁或隐藏由“关闭窗口时释放内存”设置控制。需要彻底退出时，从系统托盘选择退出。

### 系统要求

- Windows x64；安装器按 Windows 10 1809（内部版本 17763）及以上进行检查，低版本及不同系统环境仍需实际验证。
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。安装器不会替用户安装它；缺少时请先从 Microsoft 官网下载安装。
- 使用者**不需要**安装 Node.js、Rust 或 Visual Studio；这些只用于从源码构建。

### 下载与安装

1. 打开 [GitHub Releases](https://github.com/qlxsply/juju/releases)，选择需要的正式版本。
2. 若该版本提供 `*_x64-setup.exe`，下载并运行安装程序，按向导选择安装目录。缺少 WebView2 时先安装 Runtime，再重新运行安装程序。
3. 若 Release 只有 `juju.exe`，它是独立程序而非安装包：下载后直接运行，Windows 可能提示确认来源。发布流程会生成带更新签名的安装包；以 Release 中实际提供的文件为准。
4. 初次运行后，可从启动器进入工具；安装版还可使用安装过程创建的桌面或开始菜单快捷方式。

正式版卸载时可选择清理本机应用数据（包括默认 `data`），清理会避开自定义的当前及待切换业务目录。“更新与版本”中可开启每次启动自动检查或手动检查；自动检查失败会静默处理，发现新版本时每个版本最多发送一次系统通知。发现新版后可选择“下载并安装”。更新会验证签名并在安装前检查工具窗口，但完整跨版本升级仍待验收。

### 日常使用

1. 默认按 `Ctrl+Alt+Space` 显示或隐藏启动器，也可使用系统托盘。
2. 点击工具，或在启动器中按 `Q` 打开 ToTo、`W` 打开 JSON、`E` 打开 MySQL、`R` 打开设计系统工作台、`V` 打开密码本；也可以按上下方向键选择后回车。快捷键可在设置中调整。
3. 点击启动器右上角设置按钮。**显示设置**可排序和启停工具；停用会隐藏入口并停止该工具的相关后台工作，设置和数据仍保留。正在编辑或关闭检测失败时，停用可能被取消。
4. 工具的详细操作和默认快捷键见 [JSON 使用说明](docs/json/README.md)与 [ToTo 使用说明](docs/toto/README.md)。

`Esc` 是所有窗口共用的取消键，每按一次只退出一层。先取消输入法组字、弹层或拖动，再撤销当前输入框的未提交修改、取消操作或任务、退出对话框。没有内层操作时，工具按窗口复用设置关闭，启动器退回托盘。文档编辑器保留正文，关闭仍会检查未保存内容。单独的 `Esc` 不可分配，也不写入 `shortcuts.json`。

应用启动时先检查 juju 自身配置，再检查所有注册工具；全部检测完成后才启动已启用工具的后台任务。设置页面读取磁盘上的当前配置，保存后重新加载内存配置；其他运行时操作使用缓存。JSON 文档列表可使用“刷新”重新扫描文件。工具闲置超过 10 分钟后，下次打开或启用时重新检测；ToTo 后台运行期间不按闲置计算。工具启停请使用设置中的开关。

“设置 → 常规 → 窗口行为”中的“关闭窗口时释放内存”默认开启。关闭后，常用窗口关闭时会隐藏以加快下次打开，因而占用更多内存；提醒等临时窗口仍会销毁。设置立即影响之后的窗口关闭，不会立即销毁此前隐藏的窗口。

### 数据、日志与备份

正式版应用根目录为 `%LOCALAPPDATA%\juju`，开发版为 `<EXE 所在目录>\juju-dev`。两者分别维护以下目录：

```text
<应用根目录>\
├── data-location.json       # 当前生效的业务根目录指针（仅本机）
├── data-location.pending.json # 待下次启动生效的根目录（仅更改时存在）
├── logs\                    # 应用日志
├── cache\                   # 可重建缓存
├── webview\                 # WebView2 用户数据
├── runtime\                 # 本机运行状态
│   ├── updater\
│   └── tools\<工具 ID>\<业务根目录哈希>\
└── data\                    # 默认业务数据根目录
    ├── juju.json            # 数据根目录标记
    ├── config.json          # 应用设置
    ├── shortcuts.json       # 快捷键
    ├── holidays\            # 工作日/节假日数据
    └── tools\
        ├── json\
        └── toto\
            ├── toto_ing.csv        # 进行中事项
            ├── toto_end.csv        # 本月完成或取消的事项
            └── toto_end_yyyyMM.csv # 按结束月份归档的历史
```

实际业务根目录可在“设置 → 存储设置”中查看或更改；更改后分别显示当前和下次启动使用的目录，**不会自动复制现有目录的数据**。请在更改前备份业务根目录。自定义根目录直接包含 `tools`，不再追加 `data`。通过“设置 → ToTo 日程提醒 → 存储目录”可打开当前 CSV 所在目录，详见 [ToTo 数据与备份](docs/toto/README.md#数据与备份)。

“设置 → 更新与版本 → 故障排查”提供标准、调试、深度调试三个级别，可按工具和公共模块多选调试范围，留空表示全部。正式版默认标准，开发版默认调试；未显式选择级别时沿用原有已开启的调试设置。修改即时生效。标准级别记录重要状态、警告和错误；调试级别增加操作和关键步骤；深度调试增加文件和 IPC 细节。默认不记录完整命令参数、返回值、文档正文、密码或 SQL。普通文件名用摘要标识，已知系统文件保留名称。

排查时先看“最近记录”（当前进程最近 200 条已输出记录），搜索操作名、错误码或追踪编号，展开后点击“只看本次操作”。跨文件用 `sessionId`（启动，4 位大写）和 `traceId`（操作，8 位小写）一起筛选，再用 `spanId`、`parentSpanId`（步骤，4 位小写）查看调用关系。编号使用 `0123456789ABCDEFGHJKMNPQRSTVWXYZ` 或其小写形式。不同来源和并发操作可能交错写入，应按 `time` 查看发生时间。标准模式遇到警告或错误时，会从有限的内存缓冲中补写同一追踪的关键步骤（`context: true`）。

日志按本地日期写入 `juju-YYYY-MM-DD.jsonl`，每行一个 JSON 对象，单文件约 10 MiB 后分卷，受管日志总量上限 100 MiB，最多保留当天及前六个自然日。写入失败时回退到标准错误输出。导出时在日志目录以外选择新的 `.jsonl` 文件，仅合并新格式日志。旧 `.log` 可能包含业务数据，不参与导出，但计入占用、自动清理和手动清理。应用目录无法初始化时会报错并停止启动。

应用设置、JSON 文档、ToTo 数据和日志均为本地文件。关闭相关工具并正常退出应用后，再备份实际业务根目录及应用根目录中的指针和日志。

### 遇到问题

- 无法启动：确认系统和 WebView2 Runtime，尝试从可信的 Release 重新下载。未进行 Windows 代码签名的版本可能出现 SmartScreen 提示，请自行核对来源。
- 无法保存：检查数据目录是否可写、磁盘空间以及错误提示；JSON 的外部修改冲突不要直接覆盖，先备份需要保留的内容。
- 无法唤出：检查系统托盘和启动器快捷键，确认快捷键没有被其他软件占用。
- 报告问题：请提供 juju 版本、Windows 版本、复现步骤和必要日志；提交前删除文档内容、个人信息和其他敏感数据。

## 二、获取源码与本地构建

本节命令以 Windows PowerShell、仓库根目录为例。联网获取依赖和构建工具时，请使用官方来源；公司网络或代理可能影响下载。

### 获取源码

安装 [Git for Windows](https://git-scm.com/download/win)，运行安装程序并保留命令行 Git 支持。重新打开 PowerShell，验证并克隆：

```powershell
git --version
git clone https://github.com/qlxsply/juju.git
cd juju
```

也可从 GitHub 下载源码 ZIP 并解压，但需要 Git 才能方便地切换 tag、追踪修改和参与贡献。

### 安装构建依赖

| 组件 | 作用 | 获取、安装和验证 |
| --- | --- | --- |
| Node.js | 运行 TypeScript、Vite 和前端构建工具 | 从 [Node.js 官网](https://nodejs.org/)安装 Windows LTS。项目要求 Node.js 20.19+ 或 22.12+，建议使用 Node.js 22。新开终端执行 `node --version` 和 `npm --version`。 |
| pnpm 12.3.4 | 按锁文件安装前端依赖并运行项目脚本 | 使用 Node 安装环境中的 Corepack：`corepack enable`，再执行 `corepack prepare pnpm@12.3.4 --activate`；新开终端运行 `pnpm --version`。如当前 Node 不含 Corepack，请按 [pnpm 安装文档](https://pnpm.io/installation)安装指定版本。 |
| Rust stable 和 Cargo | 编译 Tauri 后端与 Windows 应用 | 从 [rustup](https://rustup.rs/) 安装 Rust，选择 MSVC 工具链。重新打开终端执行 `rustc --version`、`cargo --version`。项目声明最低 Rust 1.94；若锁定依赖要求更高版本，请使用当前 stable。 |
| MSVC C++ Build Tools 和 Windows SDK | 为 Rust/Tauri 链接 Windows 原生程序 | 在 [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 安装器中选择“使用 C++ 的桌面开发”，并安装 Windows SDK。安装完成后可使用 Visual Studio Installer 检查工作负载；在开发者 PowerShell 中运行 `where.exe link` 验证链接器。 |
| WebView2 Runtime | Tauri Windows 应用的界面运行时 | 从 [Microsoft WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) 安装 Evergreen Runtime。可在 Windows“已安装的应用”中检查，或运行下方注册表命令；实际启动应用是进一步验证。 |
| NSIS | 生成 Windows 安装向导 | Tauri 打包 NSIS 时会按需下载和验证其打包工具；首次打包需要网络。通常无需单独安装。 |

Rust 安装后确保目标架构存在：

```powershell
rustup default stable
rustup target add x86_64-pc-windows-msvc
rustup target list --installed
```

检查 WebView2 Runtime 的机器级或当前用户注册信息；至少一项存在且 `pv` 非空、非 `0.0.0.0` 才表示检测到运行时：

```powershell
Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object pv
Get-ItemProperty 'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object pv
```

安装锁定依赖并启动开发版：

```powershell
pnpm install --frozen-lockfile
pnpm tauri:dev
```

`pnpm dev` 只启动前端 Vite 服务器，适合查看界面；浏览器模式有本地模拟实现，不能替代 Windows 原生窗口、文件、快捷键和提醒测试。

### 检查与测试

```powershell
pnpm typecheck
pnpm lint
pnpm build
pnpm rust:check
cargo test --manifest-path src-tauri/Cargo.toml --lib -j 2
cargo test --manifest-path src-tauri/Cargo.toml --example verify_release -j 2
```

可另运行 `pnpm format:check` 和 `pnpm rust:fmt:check` 检查格式；仓库既有格式问题应与本次修改区分。构建可能提示较大的前端分块，这不是安装包生成成功的证明。

### 开发版与正式版

`pnpm tauri:dev`、`pnpm tauri:build` 和 `pnpm package:exe` 都是开发版，窗口和托盘带 `[DEV]`，可与正式版同时运行。开发版不启用开机启动和在线更新，默认不注册全局快捷键；需要调试时用 `juju.exe --dev-global-shortcuts` 启动。

开发版按 EXE 所在目录创建 `juju-dev`，与工作目录无关。`cargo clean` 会清除 `target` 内的开发数据。两个环境可以通过各自的 `data-location.json` 主动选择同一业务目录，此时共享业务文件和配置（包括 MySQL 密码和证书），运行状态仍按环境隔离。

正式构建由 `tauri.release.conf.json` 同时指定应用标识和 `production` 特性。渠道在构建时确定，复制正式版 EXE 仍使用正式目录。

```powershell
# 单独可执行文件，不含安装向导
pnpm package:exe

# 正式渠道 Windows x64 NSIS 安装包
pnpm release:build
```

- 第一条命令输出 `artifacts/juju.exe`。
- 第二条命令通常输出到 `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`，文件名含版本和 `x64-setup.exe`；以命令实际输出为准。GitHub 工作流使用同一安装器配置并额外生成更新签名。
- 本地正式渠道安装器使用当前源码版本，默认未签名；GitHub 发布流程额外注入更新公钥并生成签名。
- `pnpm tauri:build` 也使用 `--no-bundle`，不会生成安装包。

### GitHub 发布签名

推送 `juju_vx.y.z` tag 会触发 Windows 安装包构建；所有检查通过后工作流会**自动正式发布 Release**，无需手动发布草稿。发布工作流使用 `production` 环境中的 `RELEASE_SIGNING_PRIVATE_KEY` 作为 Tauri 签名私钥。如果生成密钥时设置了密码，还需设置 `RELEASE_SIGNING_PRIVATE_KEY_PASSWORD`；无密码时可不设置。私钥不能提交到仓库或发送给其他人，应另行安全备份。

**Warm Rust dependency cache** 工作流在 GitHub Actions 页面手动运行。发布时可按 `Cargo.lock` 复用已有缓存；缓存只包含下载的依赖，不包含编译产物或签名密钥，单个缓存原始大小超过 1 GiB 时不会保存。发布构建使用两个并行编译任务，即使命中缓存仍需编译。缓存未预热、依赖变化或缓存过期时，发布仍可正常进行，但需要重新下载依赖。不同标签的缓存不能互相复用。

客户端的 Tauri 更新公钥来自仓库根目录的 `juju.key.pub`：应用构建时嵌入该文件，发布工作流会从同一文件生成临时 Tauri 打包配置，并在构建前签名验证样本，确认私钥和公钥匹配。替换该文件并提交后，后续构建会使用新公钥；GitHub `production` 环境中的私钥也必须与之匹配，否则发布校验失败。

**更换密钥不会改变已安装客户端的信任公钥。** 已发布的客户端无法仅因为仓库文件被替换，就接受新私钥签名的更新。要平滑轮换，需要提前设计由旧密钥授权的过渡版本或提供手动安装新版本的方式；私钥丢失后无法用原信任链向旧客户端推送新密钥。不要将公钥设计为可由网络或普通本地文件直接替换的运行时配置。

Tauri 更新签名不同于 Windows Authenticode 代码签名。

### 本地预发布检查

在 Windows 上提交要发布的代码后运行，例如：

```powershell
pnpm release:check juju_v3.0.1
```

该命令从当前 `HEAD` 创建独立的临时源码快照，按标签注入版本，执行依赖安装、Lint、工具清单检查、Rust 测试、签名检查、NSIS 打包、安装包和版本签名验证、更新清单生成及前端产物归档。它不会创建 Git 标签、上传文件或发布 Release。

预检查只使用已提交的 `HEAD`，不包含暂存区和工作区的修改。若预检查脚本与 `HEAD` 不一致，或 `HEAD` 缺少配套文件，检查会在构建前停止。

预检查和 GitHub Actions 共用 `pnpm release:build`，使用同一套正式渠道配置、Windows x64 目标、NSIS 打包和前端源码映射归档流程。**预检查安装包使用正式版身份和 `%LOCALAPPDATA%\juju`，安装后可能覆盖已安装的正式版。**

预检查在源码快照中替换为临时测试公钥，并用配套临时私钥签名，不读取正式签名私钥。正常退出或报错时自动删除临时私钥；强制终止后请检查输出中的临时目录。临时安装包、签名和更新清单仅供测试，不能用于正式更新。

## 三、参与开发

开发前请阅读 [JuJu 开发指南](docs/development.md)。[新增工具流程](docs/development.md#new-tool) 包含可运行示例、前后台分工、Rust 服务扩展条件和验收清单。

使用编程代理时，参阅[项目协作规范](AGENTS.md)和 [Skill 使用指南](docs/agent-skills.md)，按任务选择工具开发、组件开发或专项验证流程。

### 技术架构

```text
Windows 用户
    │
    ├── Tauri 窗口 / 托盘 / 全局快捷键 / 系统通知
    │       └── Rust：命令、设置、文件、调度与内嵌 QuickJS
    │
    └── WebView2：React + TypeScript
            ├── 启动器、设置和工具窗口
            ├── ju 组件、shadcn/ui 基础组件、主题
            └── 工具 SDK → Tauri 原生实现或浏览器模拟实现
```

Tauri 2 在 Windows 使用 WebView2；React 负责交互，Monaco Editor 用于 JSON 编辑。ToTo 的事项、提醒和盘点由 TypeScript 实现，后台脚本在 Tauri 进程内嵌的 QuickJS 中运行。关闭 ToTo 窗口不影响已启用的后台。工具入口均由构建声明接入；当前只有 ToTo 声明后台。Rust 提供文件、调度、窗口、系统与 MySQL 连接服务。前端资源和工具后台产物都随应用发布。

### 目录与关键文件

| 路径 | 内容 |
| --- | --- |
| `src/app/App.tsx` | 启动器、视图路由和窗口生命周期事件桥接 |
| `src/tools/`、`src/sdk/` | 工具声明、发现及前后台 SDK |
| `src/tools/toto/` | ToTo 界面、设置、事项规则与后台 |
| `src/tools/json/` | JSON 工具的 Monaco 界面、设置、文档索引与操作规则 |
| `src/tools/design-system/` | 设计令牌和公共组件的交互工作台 |
| `src/components/shell/` | 设置、工具排序/开关、节假日设置 |
| `src/components/ju/`、`src/components/ui/` | juju 公共组件与底层 UI 组件 |
| `src/design-system/`、`src/styles.css` | 设计令牌、明暗主题、基础样式和焦点规则 |
| `src/services/tauri/`、`src/services/browser/` | 原生调用和浏览器模拟实现 |
| `src/sdk/windows/` | 窗口事件、就绪通知和关闭检测 |
| `src/sdk/database/`、`src/sdk/filesystem/` | MySQL 会话、元数据解码与分页、目录操作 |
| `src/tools/mysql/` | 连接配置与证书存储、结构采集、备份、比较和导出 |
| `src-tauri/src/lib.rs` | Tauri 组合根、命令注册、窗口与生命周期协调 |
| `src-tauri/src/registry/`、`src-tauri/src/windows/` | 工具清单、声明式窗口、实例与关闭管理 |
| `src-tauri/src/runtime/`、`src-tauri/src/config/` | 应用生命周期、数据根目录、配置和快捷键 |
| `src-tauri/src/filesystem/` | 文件操作、关联文档提交与回滚、外部文件监听、拖放及文件剪贴板 |
| `src-tauri/src/background/` | QuickJS 工具后台、任务调度和异步操作 |
| `src-tauri/src/database/mysql/` | MySQL 连接池、TLS、健康检查、参数化 SQL 和受限元数据查询 |
| `src-tauri/src/system/`、`src-tauri/src/logging/` | 时间、节假日与日志诊断 |
| `src-tauri/tauri.conf.json`、`capabilities/` | 应用、打包与窗口权限 |
| `src-tauri/windows/installer-hooks.nsh` | NSIS 安装器前置检查和扩展 |
| `scripts/`、`.github/workflows/release.yml` | 工具构建、打包、版本管理和 Release 发布流程 |
| `assets/icon-sources/` | [应用与工具图标设计规范](docs/icon-design.md)；运行 `pnpm icons:check` 检查原稿，`pnpm icons:generate` 生成应用及工具图标 |

### 定制与新增工具

新增内置工具时，在 `src/tools/<工具 ID>/` 放置 `manifest.json`、`ui.tsx`、图标和可选的 `settings.tsx`、`background.ts`；[ToTo](src/tools/toto/manifest.json) 提供了完整示例。声明描述启动器入口、窗口规格、就绪条件和后台入口。使用已有 SDK 能力的工具由前端和 Rust 构建自动发现。

启动器、设置页和工具采用 CSS Modules，公共组件保留同目录普通 CSS。详见[前端与界面规范](docs/development.md#frontend)。

`pnpm build` 和 Cargo 共用 `scripts/tool-manifest.mjs` 与 `scripts/build-builtin-tools.mjs` 校验清单、资源、窗口及配置引用。新增工具使用唯一 ID、单键和顺序值，顺序值取现有最大值之后。运行 `node scripts/build-builtin-tools.mjs --check` 可单独检查。

工具通过 `src/sdk/` 调用宿主，禁止直接导入 Tauri 和 `src/services/`。界面使用 `src/sdk/ui.ts` 的 `toolClient`，后台使用 `src/sdk/background/host.ts` 的 `host`。后台按序处理事件，可等待异步文件读取或数据库请求；窗口操作通过后续结果事件确认。窗口通过当前实例的 `readWindowData` 读取参数，复用时可监听 `app:builtin-window-data-changed` 后重读。有未保存内容的窗口应注册 `toolCloseCoordinator`，并验证普通关闭、停用和退出路径。构建 Rust 前先执行 `pnpm install`。

[MySQL 工具](src/tools/mysql/manifest.json) 在 `tools/mysql/connections.csv` 中**明文保存密码**，在 `tools/mysql/certificates/<连接 ID>/` 管理 PEM 证书和私钥。复制或备份业务目录会一并复制这些文件。Rust 只接收本次连接的参数和 PEM 内容，不持久化密码或证书。

界面通过 `openMysqlSession(options, signal)` 创建会话，在 `finally` 中调用 `close()`。使用 `metadata` 读取具名元数据，使用 `query` 获取结果行、`execute` 执行写入。后台通过 `host.openConnection(options)` 获取临时连接 ID，供 `watchConnection`、`query` 和 `execute` 使用，结束时调用 `releaseConnection`。内置工具按需使用这些能力，数据库操作遵循所连接账号的权限。写入失败或超时时，工具须先确认写入结果再决定是否重试。

工具显示顺序和启用状态有持久化配置；不要改动既有工具 ID 或直接覆盖用户数据。

## 许可证

本项目以仓库中的 [LICENSE](LICENSE) 为准。
