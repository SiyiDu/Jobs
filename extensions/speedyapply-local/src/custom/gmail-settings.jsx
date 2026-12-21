import React, { useEffect, useState } from "react";
import { Button } from "@heroui/react";

export function GmailSettings() {
  const [account, setAccount] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  async function update(action) {
    setBusy(true);
    setError("");
    try {
      const result = await chrome.runtime.sendMessage({
        type: "jobs:gmail",
        action,
      });
      if (!result || result.error)
        throw Error(result?.error || "请重新加载插件。");
      setAccount(result);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update("read");
  }, []);
  return (
    <section className="popup-section" aria-label="Gmail">
      <p role="status">
        {account?.address
          ? (account.expired ? "授权已失效 · " : "已连接 · ") + account.address
          : busy
            ? "正在连接 Gmail…"
            : "未连接 Gmail"}
      </p>
      <p className="popup-hint">
        请连接求职邮箱。Gmail
        只读权限覆盖整个邮箱，插件仅在投递等待验证时查找相关邮件。
      </p>
      <p className="popup-hint">
        Google 会请求查看和管理 Pub/Sub 主题与订阅。插件只接收和确认 Jobs Mail
        专用订阅的通知。
      </p>
      <p className="popup-hint">
        连接后自动填入 Greenhouse 和 Oracle 验证码，在后台打开并关闭 Workday
        验证页。邮件内容仅在本机处理。
      </p>
      {error && (
        <p className="popup-hint" data-error="true" role="alert">
          {error}
        </p>
      )}
      <div className="panel-actions">
        {(!account?.address || account.expired) && (
          <Button
            size="sm"
            autoFocus
            isDisabled={busy}
            onPress={() => void update("connect")}
          >
            {account?.expired ? "重新连接 Gmail" : "连接 Gmail"}
          </Button>
        )}
        {account?.address && (
          <Button
            size="sm"
            autoFocus={!account.expired}
            variant="secondary"
            isDisabled={busy}
            onPress={() => void update("disconnect")}
          >
            断开连接
          </Button>
        )}
      </div>
    </section>
  );
}
