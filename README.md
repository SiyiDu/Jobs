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

接口参数、邮件同步和断线恢复见 [MCP 速查](services/jobs-radar/README.md#mcp-reference)。当前可用操作以会话实际公布的工具为准。本地 `notes/open-items.md` 记录未解决问题，历史证据按需查阅。

## 云端构建

推送后自动运行公开检查。私有库的定时和手动构建默认都按主分支改动选择组件。扩展测试在本地按改动单独运行。只改扩展时，私有构建只打包、校验并分发扩展。需要完整构建时在手动入口勾选 `full`。正式发布只由本人在私有库手动选择 `activate`，默认 `verify` 仅校验。按[发布契约](services/jobs-radar/deploy/RELEASE.md#github-actions)核对产物并按需发布。两台电脑可从同一私有 Release 下载 `extension.zip` 并核对 `SHA256SUMS`，再解压至各自的固定安装目录。保留旧目录用于回退，结束当前填写后再重载。版本包不含登录态、个人配置或投递记录。

## 恢复开发环境

用所需的 Git 提交恢复源码，分别恢复私有配置、密钥、数据库和本地依赖包。服务器 Profile 是个人资料与投递附件的来源。已有安装使用固定的 `extensions/speedyapply-local/dist/`，开发测试使用独立浏览器配置。

网站和扩展的 npm 锁文件指向同一份私有归档，位于 `services/jobs-radar/web/vendor/`。缺少归档时按授权仓库 `Agile-Avocation/herouipro-v3` 的构建流程生成 `@agile-avocation/ui-pro`，用 `npm pack --ignore-scripts` 打包并核对两份锁文件。组件文档中的 `@heroui-pro/react` 对应这个本地包，开源组件继续使用 `@heroui/react` 和 `@heroui/styles`。
