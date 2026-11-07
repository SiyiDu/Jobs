# Simple 切换与旧流程退役

## 当前状态

- 代码默认 `legacy`：`Answers` 在未设置 `JOBS_ANSWER_FLOW` 时走旧流程。服务器服务目录的 `.env` 设置 `JOBS_ANSWER_FLOW=simple`；发布用的 rsync 不覆盖点文件。
- 回退：将 `.env` 改为 `JOBS_ANSWER_FLOW=legacy`（或删除该行），在服务目录执行 `docker compose up -d --no-build mcp`，不需要换镜像或扩展。
- simple 目前的答题路径见 [ANSWER-DECISIONS.md](../ANSWER-DECISIONS.md)。题库用于变更验收，离线回放不能当作真实 ATS 写入验收。

## 切换与使用记录

- 2026-10-31：用户授权试用 simple。切换生效于 2026-11-01T01:34:45Z（太平洋时间 10-31 18:34）：同一镜像重建 `mcp` 容器，健康检查通过，容器环境读回 `simple`。运行源码 0677398，扩展 build `9a5746b3890b32cf`。
- 2026-11-07：simple 改为选择题和勾选框走 Decisions、文字题走回答模型，并加入 Profile 答题设置（prompt `simple-9`，`decisions-1`）。答题路径变了，稳定一周从这一版的真实使用开始计算。源码 aaec757 于 2026-11-07T08:40Z（太平洋时间 00:40）发布，健康检查通过；扩展 build `853f50e8e7c631f3`，浏览器需重新加载扩展。同日两份 Profile 改用答题选项，备注只保留事实，并更正了 4 条点错的保存回答。
- 真实表单上的验收结果尚未记录。

## 退役门槛

1. 用户在自然申请中实测 simple：答案正确、说明可理解、写入被站点接受，正常继续。不得为收集证据刷新、重填或提交正在进行的表单。
2. 按用户授权切换 simple，记录实际生效时间、源码提交、扩展 build、实际使用结果和回退版本。
3. 从实际切换和正常使用开始连续稳定一周；有回退或新缺陷则重新计算稳定期，不从代码提交或打包日期计时。

## 满足条件后的独立删除提交

删除 `legacy_answers.py`、`flexible_answers.py`、`answer_bindings.py`、`answer_values.py`、`employer_names.py`、`answer_memory.py`、`profile_gaps.py`、`corpus_evaluate.py`，并清理只属于旧流程的导入、分支、比较代码和测试。两个引擎共用的上下文格式与范围判断已移到 `answer_context.py`；删除 `answer_memory.py` 时，只需把仍经由它再导出的导入改为 `answer_context`。

题库快照、独立标注、事件日志和真实流水线回放保留。特别检查 `question_corpus` 的旧 binding 标注和缓存关联，以及比较工具对旧引擎的依赖；它们不能让旧模块被间接保留。旧数据库表和个人资料不随源码模块删除而自动清空。

运行 simple 服务回归、扩展完整 update 检查及题库回放；核对删除前后不改变平台控件、本地规则、选项匹配与本人答案优先级。通过已提交源码的正常发布流程交付，并保留删除前可回退的镜像。

## 历史：共享事实与回答（2026-10-29 至 10-30）

- `answer_context.context_records` 提供两条引擎共用的完整保存回答上下文，保留来源、适用范围与原文。通用回答可跨公司；公司、岗位和国家边界仍然有效。改写的题意交给选答模型判断，不靠关键词短名单。
- 2026-10-30 回归修复：模型看到全部保存回答，但只有适用于本岗位（岗位、公司或通用范围）的保存回答在生成期间发生变化，才作废正在生成的回答。多个标签页同时投递时，以下变化都不作废：其他岗位或公司新存的回答、记录顺序变化、在同公司另一岗位再次确认同一回答（只改确认时间和岗位）。`test_answer_memory.py` 有回归测试。同公司再次确认后，记录自身的 `jobKey` 与 `context.jobKey` 随之一致；此前只改了 `context` 的旧记录按最近一次确认读取，不再被判为处处不适用。“模型能看到什么”和“什么变化会作废结果”是两条独立规则，不要合并。
- 旧流程的公共题意缓存换了新版本，旧的错误映射不再复用；布尔值不能直接充当文本姓名，Yes/No 映射必须与声明的极性一致；职责意愿默认不再直接算作已满足资格。
- `get_profiles` 同时返回 `saved_answers`（版本和值）以及当前的 `answer_policy`。`record_profile_answers` 写入同一份带版本的保存回答，支持幂等重试、部分回答，以及更正指定的旧记录；它不改 Profile 基本字段，也不把 AI 猜测记成用户事实。明确更正已有结构化事实时用 `update_profile_facts`。
- `answer_application_history` 只提供当前雇主的已确认申请事实。查不到记录不代表从未申请；任职和面试是不同的事实。
- 公共 SmartRecruiters Posting API 的同一响应把数字 ID 和 UUID 绑定为同一岗位；接口失败、租户不符或身份冲突时都不注册别名。参考：https://developers.smartrecruiters.com/reference/v1getposting 。
