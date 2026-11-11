import React, { useEffect, useState } from "react";
import { Description, Switch } from "@heroui/react";

// One platform's answer path while it is being moved to the direct path. An
// application keeps the path it started with; the switch applies to the next.
export function AnswerFlowSetting({ platform, name }) {
  const [selected, setSelected] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const read = async () => {
      const { settings } = await chrome.storage.local.get("settings");
      if (active) {
        setSelected(
          settings?.autofillSettings?.answerFlow?.[platform] === "direct",
        );
        setReady(true);
      }
    };
    const changed = (changes, area) => {
      if (area === "local" && changes.settings) void read();
    };
    void read();
    chrome.storage.onChanged.addListener(changed);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [platform]);
  return (
    <>
      <Switch
        isSelected={selected}
        isDisabled={!ready}
        onChange={async (value) => {
          setReady(false);
          setError("");
          try {
            const { settings = {} } =
              await chrome.storage.local.get("settings");
            const flows = { ...settings.autofillSettings?.answerFlow };
            if (value) flows[platform] = "direct";
            else delete flows[platform];
            await chrome.storage.local.set({
              settings: {
                ...settings,
                autofillSettings: {
                  ...settings.autofillSettings,
                  answerFlow: flows,
                },
              },
            });
            setSelected(value);
          } catch {
            setError("设置未保存，请重试");
          } finally {
            setReady(true);
          }
        }}
      >
        <Switch.Content className="justify-between gap-3">
          {name} 用新答题流程
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
        <Description>
          试用期间的临时开关，默认关闭。只对之后新开始的申请生效；一次申请从头到尾用同一种流程。需要服务端已发布支持新流程的版本，否则其余题目会显示“AI
          服务暂时不可用”。
        </Description>
      </Switch>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
