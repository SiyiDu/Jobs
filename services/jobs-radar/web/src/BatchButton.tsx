import { useJobKeeper } from "./useJobKeeper";
import { useEffect, useRef, useState } from "react";
import {
  Button,
  ButtonGroup,
  Dropdown,
  Input,
  Label,
  Modal,
  TextField,
  Tooltip,
  buttonVariants,
} from "@heroui/react";
import {
  openBatch,
  readCount,
  restartRound,
  saveCount,
  validCount,
} from "./job-batch";

export function BatchButton({
  query,
  date,
  editing,
  disabled,
  notify,
}: {
  query: string;
  date: string;
  editing: boolean;
  disabled: boolean;
  notify: (message: string) => void;
}) {
  const keeper = useJobKeeper(query, date, editing, notify);
  const { run, main, waiting } = keeper;
  const [keep, setKeep] = useState(
    () => !!run || localStorage.getItem("jobs:batch-mode") === "keep",
  );
  const [count, setCount] = useState(() => run?.count ?? readCount());
  const [custom, setCustom] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), [query]);
  function choose(n: number) {
    if (!validCount(n)) return;
    setCount(n);
    saveCount(n);
    keeper.resize(n);
    setCustom(null);
  }
  async function start(button: HTMLButtonElement) {
    if (run) return keeper.pause();
    if (running.current || disabled) return;
    if (keep) {
      const session = button.dataset.jobsKeepTicket;
      delete button.dataset.jobsKeepTicket;
      if (!session) return notify("请确认 Jobs 插件已启用，连接恢复后再试");
      setPending(true);
      try {
        await keeper.start(session, count);
      } catch (error) {
        notify((error as Error).message);
      } finally {
        setPending(false);
      }
      return;
    }
    // Set by the isolated bridge during the trusted click's capture phase.
    const ticket = button.dataset.jobsTicket;
    delete button.dataset.jobsTicket;
    if (!ticket) return notify("请确认 Jobs 插件已启用，连接恢复后再试");
    const controller = new AbortController();
    running.current = controller;
    setPending(true);
    try {
      const result = await openBatch(
        query,
        count,
        ticket,
        AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
      );
      if (!controller.signal.aborted) notify(result);
    } catch (error) {
      if (!controller.signal.aborted)
        notify(
          error instanceof Error && error.name !== "TimeoutError"
            ? error.message
            : "读取岗位超时，请重试",
        );
    } finally {
      running.current = null;
      setPending(false);
    }
  }
  return (
    <>
      <ButtonGroup size="sm" variant="primary" aria-label="批量打开岗位">
        <button
          type="button"
          className={buttonVariants({ size: "sm", variant: "primary" })}
          data-jobs-batch={run ? undefined : count}
          data-jobs-keep={keep && !run ? "start" : undefined}
          title={run ? (run.paused ? "继续补充" : "暂停补充") : undefined}
          disabled={(!run && disabled) || pending}
          onClick={(event) => void start(event.currentTarget)}
        >
          {run
            ? (run.paused ? "已暂停 " : waiting ? "等待中 " : "保持 ") +
              main +
              "/" +
              count
            : pending
              ? "正在打开…"
              : (keep ? "保持 " : "打开下 ") + count + " 个"}
        </button>
        <Tooltip delay={400}>
          <Dropdown>
            <Button
              isIconOnly
              size="sm"
              isDisabled={pending}
              aria-label="选择数量或重新开始"
              className="border-l border-current/25"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="m4 6 4 4 4-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Button>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu
                aria-label="选择数量或重新开始"
                onAction={(key) => {
                  if (key === "keep" || key === "once") {
                    setKeep(key === "keep");
                    localStorage.setItem("jobs:batch-mode", key);
                  } else if (key === "stop") keeper.stop();
                  else if (key === "pause") keeper.pause();
                  else if (key === "restart") {
                    void restartRound(query).then(notify, () =>
                      notify("未能清空本轮进度"),
                    );
                  } else if (key === "custom") setCustom(String(count));
                  else choose(Number(key));
                }}
              >
                {run ? (
                  <Dropdown.Item key="pause" id="pause">
                    <Label>{run.paused ? "继续补充" : "暂停补充"}</Label>
                  </Dropdown.Item>
                ) : (
                  <Dropdown.Item key="once" id="once" textValue="单次打开">
                    <Label>单次打开</Label>
                    {!keep && <span className="ml-auto">✓</span>}
                  </Dropdown.Item>
                )}
                {run ? (
                  <Dropdown.Item key="stop" id="stop">
                    <Label>停止补充</Label>
                  </Dropdown.Item>
                ) : (
                  <Dropdown.Item key="keep" id="keep" textValue="保持数量">
                    <Label>保持数量</Label>
                    {keep && <span className="ml-auto">✓</span>}
                  </Dropdown.Item>
                )}
                {[5, 10, 20].map((n) => (
                  <Dropdown.Item key={n} id={String(n)} textValue={n + " 个"}>
                    <Label>{n} 个</Label>
                    {n === count && <span className="ml-auto">✓</span>}
                  </Dropdown.Item>
                ))}
                <Dropdown.Item id="custom" textValue="自定义数量">
                  <Label>自定义数量</Label>
                </Dropdown.Item>
                {!run && (
                  <Dropdown.Item id="restart" textValue="重新开始">
                    <Label>重新开始</Label>
                  </Dropdown.Item>
                )}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
          <Tooltip.Content>模式和数量</Tooltip.Content>
        </Tooltip>
      </ButtonGroup>
      <Modal.Backdrop
        isOpen={custom !== null}
        onOpenChange={(open) => {
          if (!open) setCustom(null);
        }}
      >
        <Modal.Container>
          <Modal.Dialog className="sm:max-w-xs">
            <Modal.Header>
              <Modal.Heading>自定义数量</Modal.Heading>
            </Modal.Header>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                choose(Number(custom));
              }}
            >
              <Modal.Body>
                <TextField value={custom ?? ""} onChange={setCustom}>
                  <Label>
                    {keep ? "主组保持的岗位数" : "每批打开的岗位数"}（1–50）
                  </Label>
                  <Input
                    autoFocus
                    inputMode="numeric"
                    pattern="[0-9]+"
                    required
                  />
                </TextField>
              </Modal.Body>
              <Modal.Footer>
                <Button
                  type="button"
                  variant="secondary"
                  onPress={() => setCustom(null)}
                >
                  取消
                </Button>
                <Button type="submit" isDisabled={!validCount(Number(custom))}>
                  确定
                </Button>
              </Modal.Footer>
            </form>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
