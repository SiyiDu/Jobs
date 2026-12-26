# Jobs

Jobs 汇集岗位、管理 Profile 和投递记录。浏览器插件负责识别表单、填写、上传和展示进度。全职和实习分别绑定服务器 Profile。

## 按任务查阅

| 任务 | 入口 |
| --- | --- |
| 安装、开发、更新浏览器扩展 | [扩展说明](extensions/speedyapply-local/README.md) |
| 岗位采集、去重、网站与 MCP | [服务说明](services/jobs-radar/README.md) |
| 投递记录与岗位身份 | [申请记录与岗位身份](services/jobs-radar/README.md#application-and-profile-records) |
| 发布服务或网站、回滚 | [发布契约](services/jobs-radar/deploy/RELEASE.md) |
| 排查故障与交付修复 | [项目约定](AGENTS.md) |

实际投递使用已安装的 `jobs-apply` 技能。可用操作取决于当前工具和页面。本人使用侧边栏。AI 在页面选择「AI 接手」，确认显示「AI 正在操作」后再写入。侧栏选择「交还给我操作」可交还控制权。AI 输入不会作为本人回答学习。

接口参数、账号授权和断线恢复见 [MCP 速查](services/jobs-radar/README.md#mcp-reference)。当前可用操作以会话实际公布的工具为准。本地 `notes/open-items.md` 记录未解决问题，历史证据按需查阅。

## 第一次在 Mac 或 Windows 上开发

安装 Git、GitHub CLI、Node.js 24 和 Python 3.12。用有权访问私有构建仓库的 GitHub 账号登录。在 Windows PowerShell 中可以直接用 `npm.cmd`。

```sh
gh auth login
gh repo clone SiyiDu/Jobs
cd Jobs
npm run setup
```

脚本优先使用与 Cue 共用的 `../_private/vendor/` 缓存，缺失时从私有 Release 恢复 UI Pro 安装包，核对网站和扩展两份锁文件，安装依赖，生成共享契约，构建插件和网站，并准备后端的 `.venv`。只做插件时可用 `npm run setup -- --extension-only`，无需 Python。首次在 Chrome 加载已解压的 `extensions/speedyapply-local/dist/` 并通过网站配对。账号授权、私有配置和数据独立于开发环境，切勿复制浏览器目录。

## 换电脑或拉取更新

```sh
git pull --ff-only
npm run update
```

等待 pull 成功后再执行 update。两个 npm 命令共用同一套检查，跳过没有变化的安装和构建。只更新插件时加 `-- --extension-only`。它们不拉取代码、不重载 Chrome、不发布。日常改字段、控件和适配器继续直接改源码，等正在填的表单安全后重载扩展即可。UI、依赖或清单变更后先执行 update。跨电脑前将需要同步的改动推到相应分支。

如果私有包校验失败，先核对 GitHub 账号、Release 版本和本机文件。脚本不会覆盖已有的异常文件。授权源码和归档都留在 Git 之外。Jobs 网站、扩展和 Cue 固定使用 `@agile-avocation/ui-pro@1.1.0`。升级时从提供方 GitHub Packages 下载指定版本，校验后只在 `SiyiDu/Jobs-build-inputs` 发布一份私有缓存，并同步更新项目的安装包引用和锁文件。

## 云端构建

推送后自动运行公开检查。私有仓库的 **Trusted Jobs build** 定时检查主分支，也可以直接运行 `gh workflow run build.yml -R SiyiDu/Jobs-build-inputs`。各组件分别构建并发布私有候选包。选择 `full` 补齐当前提交缺少的组件并验证 Windows 初始化。正式发布只由本人在 **Manual Jobs release** 手动选择 `activate`，默认 `verify` 仅校验。日常云端发布无需在本机保存服务器密钥。详见[发布契约](services/jobs-radar/deploy/RELEASE.md#github-actions)。
