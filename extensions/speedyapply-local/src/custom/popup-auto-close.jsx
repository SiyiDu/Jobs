import React, { useEffect, useState } from "react";
import { Description, Switch } from "@heroui/react";

export function AutoCloseSetting() {
  const [selected, setSelected] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const read = async () => {
      const { settings } = await chrome.storage.local.get("settings");
      if (active) {
        setSelected(
          settings?.autofillSettings?.autoCloseFinishedPages !== false,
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
  }, []);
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
            await chrome.storage.local.set({
              settings: {
                ...settings,
                autofillSettings: {
                  ...settings.autofillSettings,
                  autoCloseFinishedPages: value,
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
          自动关闭已结束页面
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
        <Description>
          仅处理从 Jobs 发起的申请。投递成功或岗位失效、记录保存后，提示 5
          秒再关闭；可点「保留此页」。
        </Description>
      </Switch>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
