# 岗位、投递记录和申请页

同一个岗位可以有多个链接，也可能有多条个人申请记录。排查重复岗位时，按下面四个问题分别取证。

| 问题 | 依据 | 代码入口 |
| --- | --- | --- |
| 两条链接是否为同一岗位 | 规范化身份、站点或租户范围、已验证的别名。相似标题或相同数字只用于找候选。 | [匹配规则](../jobs_radar/job_match_rules.json)、[岗位归并](../jobs_radar/job_duplicates.py) |
| 这个人是否投过 | 用已验证的岗位身份查个人申请、时间线和提交证据。多份独立记录有冲突时保留原记录，交由核对。 | [申请匹配](../jobs_radar/application_records.py)、[测试](../tests/test_application_records.py) |
| 岗位是否仍可申请 | 需要能归属到这份岗位的明确失效证据。访问受限、网络失败、空页面和已申请提示都不足以认定岗位下架。 | [可用性](../jobs_radar/job_availability.py)、[测试](../tests/test_job_availability.py) |
| 当前标签页能否继续或关闭 | 看本次申请的来源、页面、当前步骤、回执和本人设置。 | [申请生命周期](../../../extensions/speedyapply-local/src/custom/application-run.js)、[运行约定](../../../extensions/speedyapply-local/source/ARCHITECTURE.md#submission-and-availability) |

## 已投岗位又出现在待投列表

1. 比较列表、详情和投递链接。采集批次用 `posting_candidates.py` 的索引找候选，再按平台验证。比如企业官网上的 `gh_jid` 需要对应的 Greenhouse 招聘板，不能跨公司仅凭数字合并。
2. 查代表岗位和来源别名，核对是否存在独立的申请 ID。归并移动来源观察并记录变更，保留个人时间线。新版存储通过 `application_links` 关联独立的 `application_ledger`，`applications` 是兼容视图。
3. 分别核对待投列表、已有尝试和正式确认。一次可能已执行的提交需要先核实结果，不能因为换了 URL 就再次提交。正式确认单独计数。招聘进展和邮件不能补造提交证据。
4. 检查恢复与删除的影响范围。移出个人列表、招聘方关闭岗位、本人撤销记录和关闭标签页是四种操作。排查时保留正在填写的页面。
