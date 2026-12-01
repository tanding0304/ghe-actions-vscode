# GHE Actions VS Code 插件 — 设计与实现文档

## 1. 背景与目标

### 1.1 背景
在企业内部自托管 GitHub Enterprise（GHE / GHES）环境中，官方 [GitHub Actions](https://marketplace.visualstudio.com/items?itemName=GitHub.vscode-github-actions) 插件受限于鉴权方式、内网环境或 Marketplace 限制无法使用。日常发布（Global AWS / CN 阿里云服务部署、Terraform 基础设施变更、MNS 队列与销毁任务）需要频繁在浏览器和 IDE 之间切换，尤其在以下场景体验较差：
- 手动填写 `workflow_dispatch` 参数容易选错大区（Global vs CN）或环境，且无法记忆上次填写的参数。
- 审批流程（`Build/Plan/Preview → Manual Approval → Deploy/Apply`）需要先翻看前置 Job 的部署预览 / `terraform plan`，再切回审批弹窗操作。
- 多个流程共用同一个审批环境名 `deploy-approval`，待审批任务一多容易混淆。

### 1.2 核心目标
开发一款轻量、可离线分发（`.vsix`）的 VS Code 插件，**底层完全通过本机 `gh` CLI 实现与 GHE 交互**：
- **零额外鉴权**：复用本机 `gh auth login --hostname <ghe-host>` 的认证态、内网代理与 TLS 配置。
- **全流程闭环**：在 VS Code 内完成 **触发 Workflow → 实时查看日志/Preview → 审批放行/拒绝 → 监控结果/重跑/取消**。
- **防误触**：按 Global / CN / Danger 分区展示，对 `prod`、`delete`、`destroy` 操作提供前端校验与二次确认。

---

## 2. 总体架构

```mermaid
flowchart TB
    subgraph VSCode["VS Code 插件 (Extension Host · TypeScript)"]
        direction TB
        TV["侧边栏 TreeView\n• Pending Approvals\n• Workflows (Global/CN/Danger)\n• Recent Runs & Jobs"]
        WV["主区域 Webview\n• Trigger 表单 & 命令预览\n• Run 详情 + 审批横幅 + Preview 摘要"]
        OUT["OutputChannel\n(gh CLI 审计日志)"]
        TERM["Integrated Terminal\n(gh run watch)"]
        SB["Status Bar\n(GHE Host / 待审批 / 运行中)"]

        subgraph Core["核心服务层 (全量数据来自 GHE 服务端)"]
            PARSER["WorkflowParser\n解析远端拉取的 YAML inputs"]
            STORE["StateStore\nworkspaceState 参数记忆 + YAML 缓存"]
            POLL["RunPoller\n自适应状态轮询"]
            GH["GhClient\nchild_process.execFile 封装"]
        end
    end

    CLI["本机 gh CLI\n(复用 gh auth 凭据)"]
    GHE["GitHub Enterprise Server\n(REST API / Contents / Actions / Pending Deployments)"]

    TV --> Core
    WV --> Core
    POLL --> GH
    PARSER --> GH
    GH --> OUT
    GH --> CLI
    TERM --> CLI
    CLI --> GHE
```

### 技术选型
- **插件主体**：TypeScript + VS Code Extension API（`^1.85.0`），使用 `esbuild` 打包为单文件，启动快、体积小。
- **远端 YAML 解析**：`yaml`（npm 包），**不读取本地 `.github/workflows/*.yml`**，而是通过 `gh api` 按目标分支（`--ref`）从 GHE 服务端拉取对应版本的 YAML 原文再解析，保证与实际执行完全一致。
- **Webview UI**：原生 HTML/CSS/TS（复用 VS Code CSS Variables `--vscode-*` 自动适配亮色/暗色主题），避免重型前端构建依赖，后续可按需接入轻量模板。
- **子进程调用**：严格使用 `child_process.execFile`（传参数数组，禁用 shell 拼接，杜绝命令注入）。

---

## 3. 核心功能设计

### 3.1 仓库识别与 GHE 环境自检
插件激活时（或点击刷新/认证按钮时）执行：
1. **解析目标仓库**：从当前 Workspace 的 `git remote get-url origin`（支持多 remote 切换，也支持用户手动配置任意 GHE 仓库）提取 `host`、`owner`、`repo`，拼装为 `-R <host>/<owner>/<repo>`。
2. **检测 `gh` CLI**：执行 `gh --version`（优先使用配置项 `gheActions.ghPath`，默认 `gh`；macOS/Windows 下额外探测 `/opt/homebrew/bin/gh`、`/usr/local/bin/gh` 解决 GUI 启动丢失 PATH 问题）。
3. **检测 GHE 认证状态**：执行 `gh auth status --hostname <host>`。若未登录，在侧边栏展示引导视图并提供一键打开终端执行 `gh auth login --hostname <host>`。

### 3.2 远端 Workflow 拉取、分区与参数解析
**所有 Workflow 列表、分支与参数均以 GHE 服务端为准**（避免本地未 pull、本地切分支或本地未提交修改导致参数不一致）：

1. **拉取 Workflow 列表**：执行 `gh workflow list -R <repo> --json id,name,path,state`，仅展示 `state == "active"` 的流程，并按名称/路径自动分区：

| 分区 | 匹配规则（可配置） | 示例 Workflow | 视觉标识 |
|---|---|---|---|
| **Global (AWS)** | 默认 / 非 `cn-` 非 `destroy-` | `deploy-service.yml`、`deploy-infra.yml`、`deploy-pvp-battle.yml` | 蓝色标签 |
| **CN (阿里云)** | 文件名以 `cn-` 开头或名称含 `CN` | `cn-deploy-service.yml`、`cn-deploy-infra.yml`、`cn-deploy-mns-queue.yml`、`cn-deploy-pvp-battle.yml` | 青色标签 |
| **Danger (高危)** | 文件名或名称含 `destroy` | `destroy-event-checker-infra.yml` | 红色警示标签 |

2. **按分支拉取并解析参数定义**：
   - 打开某个 Workflow 的触发面板（或在面板中切换 `--ref` 分支）时，通过 `gh api --hostname <host> -H "Accept: application/vnd.github.raw" "repos/<owner>/<repo>/contents/<path>?ref=<branch>"` 从 GHE 拉取该分支上真实的 YAML 内容。
   - 在内存中解析 `on.workflow_dispatch.inputs` 渲染表单；同时做短周期内存缓存（key 为 `<repo>::<path>::<branch>`，支持手动点击刷新强制重拉）。
   - 如果所选分支上不存在该 Workflow 或未配置 `workflow_dispatch`，界面明确提示，不允许盲目触发。

### 3.3 动态触发面板（Trigger Webview）
点击任意 Workflow 打开触发面板：
- **分支选择（`--ref`）**：通过 `gh api` 拉取远端分支列表（默认选中当前本地分支（若远端存在），否则回退为仓库默认分支）。**切换分支时自动重新从 GHE 拉取该分支的 YAML 并刷新参数表单**。
- **参数自动渲染**：
  - `choice` → 下拉框（选项较多如 `deploy-infra.yml` 的 10 个服务时支持过滤）。
  - `boolean` → 开关/复选框，**显式传值**（无论 `true`/`false` 均输出 `-f key=true/false`，兼容 `deploy-service.yml` 中 `update_league` 必填布尔值）。
  - `string` → 文本输入框，展示 YAML 中的 `description` 提示（如 `仅 game 可用`）。
- **参数历史记忆**：按 `<repo>::<workflowFile>` 将最近 5 次成功触发的参数存入 `workspaceState`，支持一键回填「上次参数」。
- **高危校验与防误触**：
  - 若存在 `confirm` 字段且触发条件为删除/销毁（如 `command == 'delete'` 或 `destroy-*`），前端校验未填对应确认词时禁用提交按钮并高亮提示。
  - 若 `environment == 'prod'` / `command == 'delete'` / `destroy-*`，触发按钮变为红色，点击后弹出 VS Code 原生 `showWarningMessage({ modal: true })` 二次确认。
- **实时命令预览**：页面底部实时展示即将执行的 `gh workflow run ...` 命令，支持一键复制或「触发并 Watch 日志」。

### 3.4 审批中心（Pending Approvals + 前置预览内嵌）
针对 `Build/Plan/Preview → Manual Approval (deploy-approval) → Deploy/Apply/Execute` 三段式流程：

1. **待审批聚合**：
   - 侧边栏顶部固定 `PENDING APPROVALS` 分组，筛选 `status == "waiting"` 的 Run。
   - 状态栏实时展示 `🛡 N 个待审批`，点击直接跳转。
2. **审批页内嵌「变更预览 / Terraform Plan」**：
   - 打开待审批 Run 时，并发执行：
     - `gh api repos/{owner}/{repo}/actions/runs/{run_id}/pending_deployments` 获取待审批 `environment.id`、`environment.name`、`reviewers`、`current_user_can_approve`。
     - 定位前置已完成 Job（名称匹配 `plan` / `build` / `preview` 或 `approve` 的前置 Job），调用 `gh run view --job <job_id> --log` 提取 `Deployment Preview` / `操作预览` / `Terraform Plan` 输出段。
   - 在审批横幅下方直接渲染 **预览卡片**（表格信息 + Terraform `+ / ~ / -` 差异着色），审批人无需手动切换 Job 翻日志。
3. **审批动作**：
   - 审批意见输入框（默认可留空或填审核说明，写入 GHE 审计记录）。
   - **批准（Approve）** / **拒绝（Reject）** 按钮，仅当 `current_user_can_approve === true` 时可用（否则置灰并提示具备权限的 Reviewer 列表）。
   - 提交后自动触发一次快速轮询，实时看到后续 `deploy` / `apply` Job 启动。

### 3.5 Run 监控、日志与快捷操作
- **侧边栏 TreeView**：展开 Run 查看 Jobs 列表与耗时；右键菜单支持 `查看详情`、`Terminal Watch`、`仅重跑失败`、`全量重跑`、`取消`、`在浏览器打开`。
- **日志视图**：按 Job 切换日志，支持勾选「仅看失败日志（`--log-failed`）」、关键字过滤与一键复制。
- **实时追踪**：点击 `Terminal Watch` 时，复用/新建名为 `GHE Actions Watch` 的 VS Code 集成终端执行 `gh run watch <id> -R <repo> --exit-status`，免去插件高频轮询日志。

---

## 4. `gh` CLI 命令映射表

| 功能场景 | 执行的 `gh` 命令 | 说明 / 兼容策略 |
|---|---|---|
| 环境检查 | `gh --version` | 校验 CLI 可用性 |
| 认证检查 | `gh auth status --hostname <host>` | 校验 GHE 登录态与 Token Scope（需含 `repo`, `workflow`） |
| 列出 Workflows | `gh workflow list -R <repo> --json id,name,path,state` | 直接从服务端获取激活的 Workflows |
| 列出远端分支 | `gh api --hostname <host> --paginate "repos/<owner>/<repo>/branches?per_page=100" --jq ".[].name"` | 填充 `--ref` 下拉列表 |
| 拉取指定分支 YAML | `gh api --hostname <host> -H "Accept: application/vnd.github.raw" "repos/<owner>/<repo>/contents/<path>?ref=<branch>"` | 拉取目标 `--ref` 分支上的真实 YAML 并解析 `inputs` |
| 触发 Workflow | `gh workflow run <file> -R <repo> --ref <branch> -f k=v ...` | boolean 显式传 `true`/`false` |
| 列出近期 Runs | `gh run list -R <repo> --limit 25 --json databaseId,displayTitle,workflowName,status,conclusion,headBranch,event,createdAt,url` | 字段均在 GHES 3.x+ 稳定支持 |
| 查看 Run & Jobs | `gh run view <id> -R <repo> --json databaseId,status,conclusion,jobs,url,headBranch,displayTitle` | 获取各 Job 的 `databaseId`、状态与步骤 |
| 查看 Job 日志 | `gh run view -R <repo> --job <jobId> --log` | 用于日志展示及提取前置 Preview / Terraform Plan |
| 仅看失败日志 | `gh run view <id> -R <repo> --log-failed` | 快速定位失败原因 |
| 实时 Watch | `gh run watch <id> -R <repo> --exit-status` | 在 VS Code 集成终端运行 |
| 查询待审批部署 | `gh api --hostname <host> repos/<owner>/<repo>/actions/runs/<id>/pending_deployments` | 获取 `environment.id`、`reviewers`、`current_user_can_approve` |
| 批准 / 拒绝部署 | `gh api --hostname <host> --method POST repos/<owner>/<repo>/actions/runs/<id>/pending_deployments -F "environment_ids[]=<envId>" -f state=<approved\|rejected> -f comment="<text>"` | 写入审批结果与审计意见 |
| 重跑 / 仅重跑失败 | `gh run rerun <id> -R <repo> [--failed]` | 支持全量与失败重试 |
| 取消运行 | `gh run cancel <id> -R <repo>` | 终止 `in_progress` / `queued` / `waiting` |
| 浏览器打开 | `gh run view <id> -R <repo> --web` | 兜底跳转 GHE 网页 |

---

## 5. 目录结构与模块划分

```text
ghe-actions-vscode/
├── package.json                 # 插件清单：contributes (views, commands, menus, configuration)
├── tsconfig.json
├── esbuild.mjs                  # 构建脚本（Extension Host + Webview 产物）
├── src/
│   ├── extension.ts             # 入口：注册命令、TreeView、StatusBar、Poller
│   ├── config.ts                # 读取 VS Code 配置 (ghPath, pollInterval, remote)
│   ├── gh/
│   │   ├── ghClient.ts          # execFile 封装、超时控制、错误分类、OutputChannel 审计日志
│   │   ├── repoResolver.ts      # 解析 git remote -> { host, owner, repo, fullRepo }
│   │   ├── actionsApi.ts        # 封装 workflow/branches/contents/run/log/pending_deployments 强类型方法
│   │   └── types.ts             # Workflow, WorkflowRun, Job, PendingDeployment 等类型定义
│   ├── parser/
│   │   ├── workflowParser.ts    # 解析从 GHE 拉取的 YAML 原文（inputs、分组、审批标记）
│   │   └── previewExtractor.ts  # 从前置 Job 日志提取 Deployment Preview / Terraform Plan 片段
│   ├── state/
│   │   ├── historyStore.ts      # workspaceState 持久化历史触发参数
│   │   └── runPoller.ts         # 自适应轮询器（有活跃任务时轮询，空闲自动暂停）
│   ├── views/
│   │   ├── approvalsTree.ts     # Sidebar: Pending Approvals TreeDataProvider
│   │   ├── workflowsTree.ts     # Sidebar: Workflows (Global / CN / Danger) TreeDataProvider
│   │   ├── runsTree.ts          # Sidebar: Recent Runs & Jobs TreeDataProvider
│   │   └── statusBar.ts         # StatusBar: GHE 状态、待审批计数、运行中计数
│   └── webview/
│       ├── triggerPanel.ts      # WebviewPanel: 动态表单、参数预设、防误触、命令预览
│       ├── runDetailPanel.ts    # WebviewPanel: 审批横幅、Preview 卡片、Jobs 与日志流
│       └── assets/              # Webview 静态脚本与样式（CSP + nonce 严格隔离）
└── test/
    ├── workflowParser.test.ts   # 用现有 workflows/*.yml 作为测试样本验证解析正确性
    └── previewExtractor.test.ts # 测试 Preview / Terraform Plan 提取逻辑
```

---

## 6. 关键技术细节与边界处理

### 6.1 安全性
- **命令执行**：`GhClient` 统一使用 `child_process.execFile(ghPath, args, { cwd, env, maxBuffer: 20 * 1024 * 1024 })`，不经过 shell，避免参数中包含引号、空格、`$()` 导致命令注入。
- **Webview 安全**：设置严格 `Content-Security-Policy`（`default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`），所有用户输入渲染前做 HTML 转义。

### 6.2 自适应轮询与 GHE Rate Limit 控制
- **活跃态**（存在 `in_progress` / `queued` / `waiting` 的 Run，且 VS Code 窗口处于聚焦状态）：每 `8s`（可配置）拉取一次 `gh run list`。
- **空闲态**（无活跃任务或窗口失焦）：自动停止定时轮询，仅在用户手动刷新、触发新任务或重新聚焦窗口时刷新。
- **并发防重入**：同一时刻同一查询只保留一个 in-flight 请求，避免子进程堆积。

### 6.3 前置 Preview / Terraform Plan 提取策略
由于 GitHub REST API 不直接返回 `$GITHUB_STEP_SUMMARY` 原文，插件通过以下可靠方式在审批页展示预览：
1. 根据 `gh run view <id> --json jobs` 找到 `approve` 之前已完成的 `plan` / `build` / `preview` Job ID。
2. 调用 `gh run view -R <repo> --job <jobId> --log` 拉取该 Job 日志。
3. 按特征锚点截取预览区（例如匹配 `部署预览`、`基础设施变更预览`、`操作预览`、`---------- Terraform Plan ----------` 等标记，或取最后一个预览步骤的完整输出），去除时间戳前缀后渲染为结构化摘要 + 彩色 diff。
4. 若日志超大（超过阈值），自动截断并在卡片顶部提供「查看完整日志」与「在 GHE 网页查看 Summary」按钮。

### 6.4 跨平台 PATH 与错误排查
- 提供配置项 `gheActions.ghPath`（默认自动探测 `gh` 及常见安装路径）。
- 所有 `gh` 执行记录（命令、耗时、退出码、stderr）统一输出到 `Output -> GHE Actions` 面板，遇到 GHES 版本字段不兼容或权限不足时一眼定位原因。

### 6.5 团队离线分发
- 执行 `npm run package`（底层调用 `vsce package`）生成 `ghe-actions-x.y.z.vsix`，直接发给团队成员通过 `Extensions: Install from VSIX...` 或 `code --install-extension ghe-actions-x.y.z.vsix` 安装，无需外网 Marketplace。

---

## 7. 对现有 Workflow 的可选优化建议（非必须，但强烈推荐）

目前 5 个审批流都共用 `environment: deploy-approval`，如果同时有多个待审批 Run，原生列表只显示 Workflow 名称。建议在现有 YAML 顶层增加一行 `run-name`（不影响任何执行逻辑）：

```yaml
# 例如 deploy-service.yml
run-name: "Global Deploy · ${{ inputs.service }} (${{ inputs.environment }})"

# 例如 cn-deploy-infra.yml
run-name: "CN Infra · ${{ inputs.service }} (${{ inputs.environment }})"
```

加上后，`gh run list` 的 `displayTitle`、侧边栏 `PENDING APPROVALS` 列表和 GHE 网页端都会直接显示服务名与环境名，极大降低审批混淆风险。

---

## 8. 分阶段实施计划

| 阶段 | 目标 | 核心交付物 |
|---|---|---|
| **Phase 1：MVP 跑通** | 侧边栏展示 + 动态触发 + 基础监控 | `GhClient`、`RepoResolver`、`WorkflowParser`（通过现有 8 个 YAML 单测）、侧边栏 3 个视图、Trigger Webview、基础 Run 详情与 `Terminal Watch` |
| **Phase 2：审批闭环** | 审批中心 + 预览内嵌 + 高危保护 | `pending_deployments` 查询与批准/拒绝、`PreviewExtractor`（Terraform Plan / 部署预览渲染）、`prod`/`delete`/`destroy` 防误触与 `confirm` 联动校验 |
| **Phase 3：体验打磨与分发** | 稳定可用 + 团队交付 | 参数历史记忆、自适应轮询、多 Remote 切换、`.vsix` 打包脚本与使用文档 |
