# 安装 GHE Actions

当前版本：**0.1.0**。安装包在 [GitHub Release](https://github.com/tanding0304/ghe-actions-vscode/releases/tag/v0.1.0) 的 `ghe-actions-0.1.0.vsix`。不需要从源码构建。

## 1. 安装插件

在 VS Code 或 Cursor 中：

1. 下载 `ghe-actions-0.1.0.vsix`。
2. 打开命令面板，执行 **Extensions: Install from VSIX...**。
3. 选中下载的文件。
4. 执行 **Developer: Reload Window**。

或在终端：

```bash
code --install-extension ghe-actions-0.1.0.vsix
```

Cursor 把 `code` 换成 `cursor`。装好后活动栏出现 **GHE Actions**。

## 2. 登录 GitHub Enterprise

插件使用本机 `gh`，不单独保存密码。

```bash
gh auth login --hostname habby.ghe.com
```

Token 需要 `repo`、`read:org`、`workflow`。在 [Personal access tokens](https://habby.ghe.com/settings/tokens) 生成后，打开该 token 的 **Configure SSO**，对目标组织（例如 `habby-labs`）点 **Authorize**。

确认：

```bash
gh auth status --hostname habby.ghe.com
```

输出里应能看到 `workflow`，并且没有 SAML 403。

## 3. 打开仓库

用 VS Code 打开要操作的 Git 仓库。`origin` 需指向 GHE，例如：

```text
habby@habby.ghe.com:habby-labs/CaribbeanPokerServer.git
```

若当前窗口没有对应 remote，在设置里填写：

```text
gheActions.repository = habby.ghe.com/habby-labs/CaribbeanPokerServer
```

然后在侧边栏点刷新。

## 4. 日常使用

- **Workflows**：按 Global / CN / Danger 列出流程。点开后选分支和参数，再点 **触发**。触发后打开这次运行的日志。
- **Pending Approvals**：待审批任务。批准后跳到后续 Deploy / Apply 日志。
- **Recent Runs**：近期运行。右键可以 Terminal Watch、重跑、取消、在浏览器打开。
- 命令和报错在 **Output → GHE Actions**。

`prod`、`delete`、`destroy` 会再确认一次。销毁或删除要填写 workflow 里要求的 `confirm` 词。
