# Jobs 浏览器插件

Manifest V3 扩展。各 ATS 适配器共用页面流程、控件和答案规则。插件负责识别表单、填写、上传和审核，全职、实习使用各自绑定的服务器 Profile。

## 安装与更新

在主工作区准备好[私有依赖包](../../README.md#恢复开发环境)和[服务的 Python 环境](../../services/jobs-radar/README.md)，进入本目录。首次安装或依赖变更时运行 `npm ci`。日常更新运行 `npm run update`。

首次使用时在浏览器扩展管理页加载已解压的 `dist/`，通过网站配对。已有安装在更新后手动重新加载，保留正在填写的页面。连接保存在浏览器里。磁盘更新、浏览器重载和雇主页面验收分别核对。

[更新脚本](scripts/update-package.mjs)生成契约后复制主工作区，在副本中检查类型和格式，构建候选包并测试。切换成功后旧版在 `artifacts/previous-dist/`，切换失败会恢复。启动后保存的改动由下次更新交付。

- `npm run update` 每次安装前检查包身份、Profile 绑定、防重复提交、回执、本地回放和安装回滚。首次安装只跑这组核心用例。已有安装但无法核实上次的文件记录时，运行全部测试。此后对照上次成功安装的快照，追加变更的测试，并沿模块导入、再导出和共用测试助手找到受影响的测试。按短名称加载的模块、适配器和控件对应的平台用例、自动填写和审核等相关专项也会纳入。输出的 `testFiles` 列出实际选择。
- 扩展测试在本地完成。私有 GitHub Actions 从已提交的代码构建 `extension.zip`，检查扩展身份、版本、入口文件和压缩包完整性。勾选 `full` 只扩大构建范围，云端仍不运行扩展测试。
- 运行时拼接的模块名或只通过消息关联的行为仍可能漏选。开发时用 `node --test tests/文件名.test.mjs` 验证具体修复。需要完整回归时用 `npm run verify`，它运行全部测试，不安装。完整回归并安装用 `npm run update -- --full`，一次构建的候选包通过后直接安装。测试文件与类型检查配置只参与验证和快照过期判断，不改变 `version_name`。

多个线程同时开发时，先跑相关用例，直接用 `npm run update` 做最终检查和安装。遇到更新锁，等当前更新结束再运行，保留其他任务的锁和候选包。快照、Node 环境、依赖标记、本地回放数据和已安装包与上次通过的记录一致时，返回 `unchanged: true`，不重复测试、构建或替换旧版。若手动改过依赖目录内容，可用 `npm run update -- --force` 强制重跑。返回的 `timingsMs` 记录各阶段的毫秒数。

更新和验证默认同时跑两个测试文件，系统允许时降低进程优先级。投递时如需进一步降低负载，可用 `JOBS_UPDATE_TEST_CONCURRENCY=1 npm run update`。

## 使用

- 在个人资料的「事实 → 链接与附件」里，每份 Profile 可单独上传一份成绩单 PDF（最大 1 MB）。点「保存更改」后，新申请遇到必填成绩单上传框时会使用绑定的文件。没有成绩单时留给本人处理。
- 简历保留各平台的上传和解析流程。简历和成绩单只用绑定 Profile 的原件。必填且空白的求职信文本框仍直接填写。
- 其他必填且空白的原生文件上传框允许 PDF 时，AI 根据题目和说明判断能否用现有资料起草。插件在本地排版成黑白单页 PDF（US Letter、Times 字体），上传后将正文列入提交前核对。要求原件、资料不足、排版失败或格式不兼容时，留给本人处理。
- 网站「设置 → 页面流程」中的「AI 开放题免审」默认关闭。开启后，单行和多行开放题的 AI 草稿写入后，内容与原文一致且未要求另行确认时免审。选择题、附件和未确定的答案仍按原规则处理。自动下一页和自动提交各自独立。

- 工具栏图标打开当前窗口的侧边栏。只有从 Jobs 单个或批量打开、且启用「自动开始」的新申请才会自动启动。其他新申请在侧栏点「开始」，直接进入表单也一样。页面流程设置和默认 Profile 由网站管理，暂停和继续按申请生效。
- 侧栏和答题台共用审核记录。数字键选项，J/K 换题，方括号切页，G 回网页。Enter 保留答案或确认本页。提交需点击确认按钮。答题台的未写入草稿只在当前审核的内存中保留。
- 本人输入和 AI 接管分开记录。已保存回答按来源和适用范围使用。当前申请固定 Profile 和资料版本，待同步的编辑及回执保留到同步完成。提交尝试、网站确认和曾经申请过的提示是三种不同证据。

## 开发与验证

`npm run build` 只构建候选包。`npm run develop` 生成独立的 `artifacts/development/`，用隔离的 Chrome 配置和测试连接加载。

| 检查 | 命令 |
| --- | --- |
| 行为、结构、类型、格式 | `npm test`、`npm run typecheck`、`npm run format:check` |
| 扫描与页面流程性能 | `npm run measure:scanner`、`npm run measure:page` |
| 侧边栏、答题台、后台页面写入 | 分别运行 `node scripts/verify-panel-browser.mjs`、`node scripts/verify-console-browser.mjs`、`node scripts/verify-console-writes-browser.mjs`，后接 playwright-core 路径和 Chrome 可执行文件路径 |

浏览器脚本使用合成资料和独立实例，结束时清理自己生成的候选包。合成速度和本地检查不能替代雇主页面验收。

按任务查看[代码入口与运行契约](source/ARCHITECTURE.md)、[回放与复现](source/REPRODUCTION.md)、[服务端答题](../../services/jobs-radar/ANSWER-DECISIONS.md)和[项目排障约定](../../AGENTS.md#investigating-and-fixing-bugs)。
