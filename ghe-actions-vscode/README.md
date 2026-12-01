# GHE Actions

在 VS Code 里通过本机 `gh` 操作 GitHub Enterprise 上的 Actions：触发 `workflow_dispatch`、查看运行和日志、审批 `deploy-approval`。

## 准备

1. 安装并登录：`gh auth login --hostname <ghe-host>`，token 需要 `repo` 和 `workflow`。
2. 用 VS Code 打开对应 Git 仓库，或设置 `gheActions.repository` 为 `host/owner/repo`。

## 安装

下载 [v0.1.0 安装包](https://github.com/tanding0304/ghe-actions-vscode/releases/tag/v0.1.0) 里的 `ghe-actions-0.1.0.vsix`。步骤见 [安装说明](https://github.com/tanding0304/ghe-actions-vscode/blob/master/ghe-actions-vscode/INSTALL.md)。

```bash
code --install-extension ghe-actions-0.1.0.vsix
```

侧边栏 **GHE Actions** 分为待审批、按 Global / CN / Danger 分区的 Workflow、近期运行。命令输出在 **Output → GHE Actions**。实时日志用 **Terminal Watch**（终端名 `GHE Actions Watch`）。

`prod`、`delete` 和名称或文件名含 `destroy` 的触发会弹窗确认。存在 `confirm` 时，销毁必须填描述里的确认词（如 `destroy`），`command=delete` 必须填 `delete`。
