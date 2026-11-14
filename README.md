# Jobs

私人求职工作区：Jobs 管理岗位、Profile 和投递记录；浏览器插件负责识别表单、填写、上传和进度提示。当前使用方式是插件辅助填写，由本人检查并最终提交。全职和实习按岗位绑定各自的服务器 Profile，不共用一份默认答案或附件。

## 从哪里开始

| 工作 | 入口 |
| --- | --- |
| 安装、开发和更新浏览器插件 | [插件说明](extensions/speedyapply-local/README.md) |
| 服务、数据与接口 | [Jobs](services/jobs-radar/README.md) |
| 服务发布和回滚 | [发布契约](services/jobs-radar/deploy/RELEASE.md) |
| 修改代码、修复故障的约定 | [AGENTS.md](AGENTS.md) |
| 还没修的问题 | [未完成事项](notes/open-items.md) |
| 原生工具与实际投递流程 | [接口说明](notes/jobs-radar.md)；实际投递使用已安装的 `jobs-apply` 技能 |

`notes/` 是本机工程证据，不进入 Git；在新的 checkout 中可能不存在。个人资料和附件从服务器 Profile 读取，工程记录不充当第二份个人档案或投递台账。

## 维护边界

- `extensions/speedyapply-local/`：共享控件、答案规则、30 个 ATS 适配器和本地安装流程。修复后运行 `npm run update`；浏览器重载与真实页面验证另行确认。
- `services/jobs-radar/`：采集、网站、MCP、Profile 和权威投递记录。服务部署只走提交后的发布流程。
- `scripts/`：仍在使用的管理和诊断工具。旧本地领岗/记账以及一次性改简历脚本已经退出运行入口。
- `notes/ats-bugs/` 和平台索引是旧案例流程的冻结历史，不再更新；`notes/archive/` 和 `services/jobs-radar/docs/archive/` 保存历史证据，不能当作当前操作说明。

开发扩展使用独立浏览器 profile；日常安装保留固定 `dist`。私人配置、数据库、附件、现有回滚包和未解决故障证据不按缓存处理。换机器时先拉取 `main`，另行恢复不进 Git 的 `.env`、私钥、数据库和网站的 `services/jobs-radar/web/vendor`（私有 HeroUI Pro 包），再按锁文件安装依赖；路径与密钥位置见 [AGENTS.md](AGENTS.md)。

HeroUI Pro 现使用授权仓库 `Agile-Avocation/herouipro-v3` 的 `@agile-avocation/ui-pro@1.0.0-beta.11`，源码版本为 `6f26e76d9538f523d71c41bb74b82fe081f09d83`。按该仓库的 Yarn 构建流程生成组件库，再用 `npm pack --ignore-scripts` 打包到上述私有 `vendor` 目录；网站和扩展各自的 npm 锁文件校验同一份归档。MCP 与 Skills 使用本机配置的 Proxy Hub，不再依赖 CollectUI 安装器。

## 两种操作模式

本人使用侧边栏；AI 使用申请页面上的 Jobs 卡片。AI 操作前先点「AI 接手」，页面持续显示「AI 操作中」。读取状态不会切换模式。双方共用准备回答、补答编辑和整批确认的执行逻辑；准备回答只处理当前页，不点击下一步或提交。条件字段、上传和网站校验仍需通过后才能继续。

AI 操作产生的页面输入和审核答案不会保存成本人的回答。切回本人必须在侧边栏显式关闭「AI 操作中」；此前积压的输入不会随之获得本人身份。只有带本人来源及适用上下文的保存答案可被复用，来源未知的历史记录不会自动升级。

页面卡片采用与侧边栏相同的编辑器和版本校验，兼容嵌入式表单。当前工具环境没有 WebMCP 调用入口，因此采用可由浏览器读取和操作的页面卡片。远程控制作为过渡兼容保留，待获得真实申请授权并完成零远程命令验收后再删除；本地测试不替代该验收。
