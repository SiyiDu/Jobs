# 填表源码入口

[构建脚本](../../scripts/build.mjs)从 [content.js](../entries/content.js) 和 [background.js](../entries/background.js) 打包。构建输出的两个模块清单可用来核对实际依赖。

| 要追踪的行为                 | 入口                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面启动、ATS 识别和平台结构 | [shell](shell.js)、[routing](routing.js)、[adapters 目录](adapters/)、[platform-config](../../src/custom/platform-config.js)                                     |
| 账号与同公司排队             | [account-step](shared/account-step.js)、[application-run](../../src/custom/application-run.js)                                                                   |
| 页面阶段、Profile 版本与文档 | [JobsPageSession](../../src/custom/control-content.js)                                                                                                           |
| 一轮填写、字段决定和写入     | [JobsAutomatic.advance](../../src/custom/automatic-fill.js)、[JobsFormPipeline](../../src/custom/form-pipeline.js)                                               |
| 问题识别、回答来源、选项匹配 | [profile-answers](../../src/custom/profile-answers.js)、[answer-resolver](../../src/custom/answer-resolver.js)、[option-match](../../src/custom/option-match.js) |
| 控件发现、校验与读回         | [control-fields](../../src/custom/control-fields.js) 及同目录各组件的 `*-controls.js`                                                                            |
| 草稿、审核和本人回答学习     | [ai-review](../../src/custom/ai-review.js)、[answer-memory](../../src/custom/answer-memory.js)                                                                   |
| 提交尝试、回执和同步         | [response-capture](shared/response-capture.js)、[submission-background](../../src/custom/submission-background.js)、[sync](../../src/custom/sync.js)             |

跨模块约定见[运行契约](../ARCHITECTURE.md)。新增平台以当前路由、适配器目录和行为测试为准。
