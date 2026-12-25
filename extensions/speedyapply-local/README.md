# Jobs 浏览器插件

Manifest V3 扩展。各 ATS 适配器共用页面流程、控件和答案规则。插件负责识别表单、填写、上传和审核，全职、实习使用各自绑定的服务器 Profile。

## 安装与更新

**改字段、控件、平台适配器或后台逻辑**，在主工作区改完保存，等当前表单处理完后，在 Chrome 扩展管理页点一次「重新加载」。不用跑 npm、构建或全量测试。在新页面确认改动，别为了验证刷新正在填写的表单。

首次安装按[根目录说明](../../README.md)执行 `npm run setup -- --extension-only`。在 Chrome 加载已解压的 `dist/`，再通过网站配对。拉取代码后在仓库根目录运行 `npm run update -- --extension-only`。需要手动重建 UI、清单、匹配域名或启动脚本时，在插件目录运行 `npm run build`。移动仓库后重新运行 setup，并检查 Chrome 指向的目录。

本地 `dist/` 直接链接到当前工作区的 `source/`、`src/custom/` 和共享契约目录。只在源码里改，不要手改或分发 `dist/`。UI 构建直接写入现有目录。

## 使用

### Gmail 邮箱验证

在侧栏「⋯ → 邮箱验证」连接求职 Gmail。Google 的只读授权覆盖整个邮箱。Chrome 管理访问令牌。插件在本机保存连接邮箱和状态。申请等待验证时，邮箱一致才查询近期相关邮件。断开后停止查询并清除插件的本地授权缓存。在 Google 账号中可撤回授权。

新岗位等待时先补查最近的邮件。Workday 优先从本次申请的注册或重发时间所在秒开始查，最多回查 24 小时。没有可用记录时从验证提示出现前 5 秒查起。等待从提示出现时算起，持续 120 秒。Gmail 查询失败时侧栏会显示重试状态。所有岗位共用一个 Gmail 收件箱监听。Chrome 直接向 Google 的专用 Pub/Sub 订阅等待事件，收到后根据 Gmail 历史记录只检查新增邮件。通知失败时短时补查，最后一个等待结束后停止。无需打开 Gmail 网页。

Google 的 Pub/Sub 授权可查看和管理主题与订阅。插件仅对 Jobs Mail 的 `jobs-gmail-events-sub` 调用 `pull` 和 `acknowledge`，只请求确认标识。专用订阅面向单个求职邮箱和一个浏览器实例。换 Google 账号时需确认它有该订阅的消费权限。仅在插件的会话存储中记录已分配的邮件 ID。

Greenhouse 和 Oracle 只在验证码框为空、岗位公司与邮件唯一匹配时填写。自动填好后，Oracle 点一次 Verify，Greenhouse 仅在开启「自动提交」时再点一次 Submit。手动输入时由你确认。

Workday 在同一租户的后台标签页打开激活链接，加载后关闭辅助页。申请过程中，开启「自动下一页」且使用默认账号时，原页会再尝试一次登录。提交后的登录弹窗也会显示邮箱验证状态。同一标签页有匹配的近期提交且登录邮箱与绑定的 Gmail 一致时，插件可以打开验证链接，随后由本人登录查看进度。原页已关闭就停止。网页决定验证和投递结果。插件不把验证邮件、链接和验证码发给 Jobs 服务或 AI。

OAuth 客户端绑定正式包的 Chrome 扩展 ID。测试模式仅允许登记的测试账号。发布到 Chrome Web Store 后，用商店分配的扩展 ID 更新 OAuth 客户端。

### 投递

- 在个人资料的「事实 → 链接与附件」里，每份 Profile 可单独上传一份成绩单 PDF（最大 1 MB）。点「保存更改」后，新申请遇到必填成绩单上传框时会使用绑定的文件。没有成绩单时留给本人处理。
- 简历保留各平台的上传和解析流程。简历和成绩单只用绑定 Profile 的原件。必填且空白的求职信文本框仍直接填写。
- 其他必填且空白的原生文件上传框允许 PDF 时，AI 根据题目和说明判断能否用现有资料起草。插件在本地排版成黑白单页 PDF（US Letter、Times 字体），上传后将正文列入提交前核对。要求原件、资料不足、排版失败或格式不兼容时，留给本人处理。
- 网站「设置 → 页面流程」中的「AI 开放题免审」默认关闭。开启后，单行和多行开放题的 AI 草稿写入后，内容与原文一致且未要求另行确认时免审。选择题、附件和未确定的答案仍按原规则处理。自动下一页和自动提交各自独立。

- 工具栏图标打开当前窗口的侧边栏。只有从 Jobs 单个或批量打开、且启用「自动开始」的新申请才会自动启动。其他新申请在侧栏点「开始」，直接进入表单也一样。页面流程设置和默认 Profile 由网站管理，暂停和继续按申请生效。
- 侧栏和答题台共用审核记录。数字键选项，J/K 换题，方括号切页，G 回网页。Enter 保留答案或确认本页。提交需点击确认按钮。答题台的未写入草稿只在当前审核的内存中保留。
- 本人输入和 AI 接管分开记录。已保存回答按来源和适用范围使用。当前申请固定 Profile 和资料版本，待同步的编辑及回执保留到同步完成。提交尝试、网站确认和曾经申请过的提示是三种不同证据。

## 开发与验证

改字段名或选择器时直接核对对应规则或控件。有疑问时再运行相关测试，例如 `node --test tests/tag-components.test.mjs`。

改动共享契约时先运行 `node scripts/generate-contracts.mjs`。需要全量回归时，集中改完后运行一次 `npm run verify`。它检查类型、格式并运行全套测试，需要[服务的 Python 环境](../../services/jobs-radar/README.md)。测试使用系统临时目录，不改 Chrome 正在加载的文件。

私有 GitHub Actions 从已提交的代码构建并校验 `extension.zip`。本地运行 `node scripts/build.mjs` 可生成带源码副本的独立临时包。`npm run develop` 生成独立的 `artifacts/development/`，用隔离的 Chrome 配置和测试连接加载。

| 检查 | 命令 |
| --- | --- |
| 行为、结构、类型、格式 | `npm test`、`npm run typecheck`、`npm run format:check` |
| 扫描与页面流程性能 | `npm run measure:scanner`、`npm run measure:page` |
| 侧边栏、答题台、后台页面写入 | 分别运行 `node scripts/verify-panel-browser.mjs`、`node scripts/verify-console-browser.mjs`、`node scripts/verify-console-writes-browser.mjs`，后接 playwright-core 路径和 Chrome 可执行文件路径 |

浏览器脚本使用合成资料和独立实例，结束时清理自己生成的候选包。合成速度和本地检查不能替代雇主页面验收。

按任务查看[代码入口与运行契约](source/ARCHITECTURE.md)、[回放与复现](source/REPRODUCTION.md)、[服务端答题](../../services/jobs-radar/ANSWER-DECISIONS.md)和[项目排障约定](../../AGENTS.md#investigating-and-fixing-bugs)。
