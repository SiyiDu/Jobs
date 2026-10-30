# Simple 切换与旧流程退役

本次代码整理不切换回答流程。`Answers` 保留 `JOBS_ANSWER_FLOW=legacy` 的默认行为及回退能力。题库用于后续变更验收，不把离线回放当作真实 ATS 写入验收。

## 真实使用门槛

1. 用户在自然申请中实测 simple：答案正确、说明可理解、写入被站点接受，正常继续。不得为收集证据刷新、重填或提交正在进行的表单。
2. 按用户授权切换 simple，记录实际生效时间、源码提交、扩展 build、实际使用结果和回退版本。
3. 从实际切换和正常使用开始连续稳定一周；有回退或新缺陷则重新记录稳定期，不从代码提交或打包日期计时。

当前状态：尚无用户确认的 simple 真实验收与切换时间；稳定期未开始，旧模块保留。

## 满足条件后的独立删除提交

删除 `legacy_answers.py`、`flexible_answers.py`、`answer_bindings.py`、`answer_values.py`、`employer_names.py`、`answer_memory.py`、`profile_gaps.py`、`corpus_evaluate.py`，并清理仅属于旧流程的导入、分支、比较代码和测试。

题库快照、独立标注、事件日志和真实流水线回放保留。特别检查 `question_corpus` 的旧 binding 标注/缓存关联，以及比较工具对旧引擎的依赖；它们不能让旧模块被间接保留。旧数据库表和个人资料不随源码模块删除而自动清空。

运行 simple 服务回归、扩展完整 update 检查及题库回放；核对删除前后不改变平台控件、本地规则、选项匹配与本人答案优先级。通过已提交源码的正常发布流程交付，并保留删除前可回退镜像。


## 共享事实与回答（2026-10-29）

- `answer_memory.context_records` 提供两条引擎共用的完整保存回答上下文，保留来源、适用范围与原文。通用回答可跨公司；公司/岗位/国家边界仍有效。改写题意交给选答，不靠关键词短名单。
- `get_profiles` 同时返回 `saved_answers` 的版本和值，以及当前 `answer_policy`。`record_profile_answers` 使用同一份版本化保存回答，明确用户补答支持幂等重试、部分回答和指定旧记录的更正。它不修改 Profile 基本字段，也不记录 AI 猜测为用户事实。明确更正已有结构化事实时使用 `update_profile_facts`，带当前 `last_sync` 并验证完整 schema；附件和其他字段原样保留，避免本地规则继续读取旧事实。
- `answer_application_history` 只提供当前雇主的已确认申请事实。未查到记录不表示从未申请，任职和面试仍是不同事实。
- 新公共题意缓存版本使旧的错误映射不再复用；布尔值不能直接充当文本姓名，Yes/No 映射必须与声明极性一致。职责意愿默认不再直接计算为已满足资格。
- 公共 SmartRecruiters Posting API 的同一响应把数字 ID 和 UUID 绑定为同一岗位；接口失败、租户不符或身份冲突均不注册别名。参考：https://developers.smartrecruiters.com/reference/v1getposting 。

后续退役旧引擎时，先将两个引擎仍共用的上下文格式与范围判断移至独立共享模块，不能连同旧 `answer_memory` 文件一起误删。真实页面验收与服务/扩展检查仍分开记录；本次不恢复投递、不切换 simple。
