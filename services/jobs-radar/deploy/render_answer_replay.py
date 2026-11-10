"""Render a completed private replay for owner review; never print answers."""
import argparse
import json
import os
from pathlib import Path


def label(field, row):
    value=row.get('value')
    if value is None: return '留空'
    labels={o['value']:o['label'] for o in field['options']}
    if isinstance(value,list): return '；'.join(labels.get(v,v) for v in value)
    if isinstance(value,bool): return '是' if value else '否'
    return labels.get(value,value)


def render(report):
    summary=report['summary']; metrics=summary['metrics']
    count = len(report.get('profileNames', ['Intern', 'Newgrad']))
    lines=['# 答题回放：待本人审核','',
        f"已处理 {report['pages']} 个题库页面、{count} 份资料，共 {summary['questions']} 条快照重演结果。",'',
        '本报告从去值快照开始，用当前资料重演本地规则、剩余题请求和快照写入；不是还原历史请求，也未验证真实 ATS。动态选项只使用已录制结果，平台专属绑定和上传不在回放范围内。','',
        '| 检查 | 数量 |','| --- | ---: |']
    for key,title in [('local','本地规则已填'),('unknown','留空'),('snapshotWriteFailures','快照写入未成功'),('wrongGold','有标准答案的已填错答'),('unansweredGold','有标准答案但留空'),('invalidOptions','无效选项'),('internalValues','内部枚举值'),('chineseMissing','缺中文题意或理由')]:
        lines.append(f'| {title} | {metrics.get(key,0)} |')
    lines += ['',f"标准答案覆盖 {summary['goldCount']} 条；其他答案还未判定对错。已排除 {summary.get('excludedPages',0)} 页损坏的题库输入。",
        f"{summary['contextIncomplete']} 条缺少完整岗位上下文；{summary['captureGaps']} 次控件捕获不完整或不支持；{summary['failures']} 次调用失败。",
        '这些是模型与题库回放结果，尚未证明真实 ATS 写入和继续操作成功。','']
    for title,key in [('与本人答案不一致','wrongGold'),('本人答过但回放留空','unansweredGold'),('其余答案的随机 30 条抽查','sample')]:
        lines += ['## '+title,'']
        for i in report[key]:
            r=report['results'][i];field=r['field'];answer=r['answer']
            lines += [f"### {i+1}. {r['profileName']} · {answer.get('questionZh') or field['question']}",'',
                f"- 原题：{field['question']}",f"- 页面：{r['page']}",
                f"- 回放答案：{label(field,answer)}",f"- 来源：{'本地规则' if answer['stage']=='local' else '服务端'}",
                f"- 中文：{answer.get('answerZh') or '—'}",f"- 理由：{answer.get('reasonZh') or '—'}"]
            if r['gold'] is not None: lines.append(f"- 已有标准答案：{r['gold']}（{r['goldSource']}）")
            lines += ['- 本人审核：待核对','']
    return '\n'.join(lines)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input',required=True);parser.add_argument('--output',required=True)
    args=parser.parse_args();report=json.loads(Path(args.input).read_text())
    fd=os.open(args.output,os.O_CREAT|os.O_TRUNC|os.O_WRONLY,0o600)
    with os.fdopen(fd,'w') as output: output.write(render(report))
    print(json.dumps({'rendered':True,**{key:len(report[key]) for key in ('wrongGold','unansweredGold','sample')}}))
