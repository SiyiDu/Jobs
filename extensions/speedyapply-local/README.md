# Jobs 浏览器插件

Manifest V3 扩展。各 ATS 适配器共用页面流程、控件和答案规则。插件负责识别表单、填写、上传和审核，全职、实习使用各自绑定的服务器 Profile。

## 安装与更新

在主工作区准备好[私有依赖包](../../README.md#恢复开发环境)和[服务的 Python 环境](../../services/jobs-radar/README.md)，进入本目录。首次安装或依赖变更时运行 `npm ci`。日常更新运行 `npm run update`。

首次使用时在浏览器扩展管理页加载已解压的 `dist/`，通过网站配对。已有安装在更新后手动重新加载，保留正在填写的页面。连接保存在浏览器里。磁盘更新、浏览器重载和雇主页面验收分别核对。

[更新脚本](scripts/update-package.mjs)在启动时复制主工作区源码，在副本里生成契约、运行测试、类型和格式检查、构建并核对安装版本。切换成功后旧版在 `artifacts/previous-dist/`，切换失败会恢复。启动后保存的改动由下次更新交付。更新中遇到占用或安装版本变化，等当前更新结束再重跑。保留其他任务的锁和候选包。

## 使用

- 工具栏图标打开当前窗口的侧边栏。手动打开的岗位详情页可点「开始」或进入申请表。从 Jobs 打开的页面遵循「自动开始」。页面流程设置和默认 Profile 由网站管理，暂停和继续按申请生效。
- 侧栏和答题台共用审核记录。数字键选项，J/K 换题，方括号切页，G 回网页。Enter 保留答案或确认本页。提交需点击确认按钮。答题台的未写入草稿只在当前审核的内存中保留。
- 本人输入和 AI 接管分开记录。已保存回答按来源和适用范围使用。当前申请固定 Profile 和资料版本，待同步的编辑及回执保留到同步完成。提交尝试、网站确认和曾经申请过的提示是三种不同证据。

## 开发与验证

`npm run build` 只构建候选包。`npm run develop` 生成独立的 `artifacts/development/`，用隔离的 Chrome 配置和测试连接加载。

| 检查 | 命令 |
| --- | --- |
| 行为、结构、类型、格式 | `npm test`、`npm run typecheck`、`npm run format:check` |
| 扫描与页面流程性能 | `npm run measure:scanner`、`npm run measure:page` |
| 侧边栏、答题台、后台页面写入 | 分别运行 `node scripts/verify-panel-browser.mjs`、`node scripts/verify-console-browser.mjs`、`node scripts/verify-console-writes-browser.mjs`，后接 playwright-core 路径和 Chrome 可执行文件路径 |

浏览器脚本使用合成资料和独立实例，不访问日常扩展或真实申请。合成速度和本地检查不能替代雇主页面验收。旧 `verify-popup-browser.mjs` 保留包内设置界面验证，原生侧边栏以 panel 脚本为入口。

按任务查看[代码入口](source/content/README.md)、[运行契约](source/ARCHITECTURE.md)、[回放与复现](source/REPRODUCTION.md)、[服务端答题](../../services/jobs-radar/ANSWER-DECISIONS.md)和[项目排障约定](../../AGENTS.md#investigating-and-fixing-bugs)。
